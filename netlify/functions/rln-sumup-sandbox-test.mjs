import { withLambda } from '@netlify/aws-lambda-compat';
import { getUser } from '@netlify/identity';
import { getSettings, buildOrder, saveOrder, getOrder, sendPaidEmails, sendRequestEmails, now, enabled, ordersStore } from '../lib/rln-service.mjs';

// Diagnostic temporaire : aucune clé de production, aucun numéro de carte traité ici.
import { allowedCard } from '../lib/rln-core.mjs';
const preview='https://deploy-preview-2--rucher-louve-noire-site.netlify.app';
const route='/.netlify/functions/rln-sumup-sandbox-test';
const identity='https://rucher-louve-noire-site.netlify.app/.netlify/identity/user';
const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'};
const json=(statusCode,data)=>({statusCode,headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(data)});
const safe=()=>process.env.RLN_ENVIRONMENT==='test'&&process.env.SUMUP_AUTO_PAYMENTS==='false'&&enabled();
function credentials(){
 const key=(process.env.SUMUP_SANDBOX_API_KEY||'').trim(), merchant=(process.env.SUMUP_SANDBOX_MERCHANT_CODE||'').trim();
 if(!key.startsWith('sup_sk_')||!/^M[A-Za-z0-9]+$/.test(merchant))throw Error('Identifiants Sandbox absents ou invalides.');
 if(key===(process.env.SUMUP_API_KEY||'').trim()||key===(process.env.sumup_api_key||'').trim()||merchant===(process.env.SUMUP_MERCHANT_CODE||'').trim())throw Error('Identifiants identiques à la production : test bloqué.');
 return {key,merchant};
}
async function authorized(event){
 const expected=(process.env.RLN_ADMIN_EMAIL||'').trim().toLowerCase();
 const matches=(email,roles)=>!!expected&&typeof email==='string'&&email.trim().toLowerCase()===expected&&Array.isArray(roles)&&roles.includes('admin');
 try{const u=await getUser();if(u&&matches(u.email,u.roles))return true;}catch{}
 const bearer=event.headers?.authorization||event.headers?.Authorization||'';
 if(!/^Bearer [A-Za-z0-9._~+/-]+={0,2}$/.test(bearer))return false;
 const r=await fetch(identity,{headers:{Authorization:bearer},redirect:'error',signal:AbortSignal.timeout(7000)});
 if(!r.ok)return false;const u=await r.json();return matches(u.email,u.app_metadata?.roles);
}
async function sumup(path,method,body,cred){
 const r=await fetch('https://api.sumup.com/v0.1/checkouts'+path,{method,headers:{Authorization:'Bearer '+cred.key,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('SumUp : HTTP '+r.status+'. Vérifier les identifiants et les autorisations Sandbox.');
 return await r.json();
}
function validDetails(data,o,merchant){
 return data&&data.id===o.checkoutId&&data.checkout_reference===o.id&&data.merchant_code===merchant&&data.currency==='EUR'&&typeof data.amount==='number'&&Number.isFinite(data.amount)&&Math.abs(data.amount*100-o.quote.totalCents)<1e-6;
}
function checkoutLink(url){const u=new URL(url);if(u.protocol!=='https:'||u.hostname!=='checkout.sumup.com'||u.username||u.password||u.port)throw Error('Adresse de paiement SumUp inattendue.');return u.href;}
async function create(cred,fixture=null){
 const s=await getSettings();
 // buildOrder impose une identité fictive et recalcule les prix côté serveur.
 const o=buildOrder(fixture?{payment:'bank',fulfillment:fixture.fulfillment,cart:fixture.cart}:{payment:'bank',fulfillment:'pickup',cart:{'printemps:500':1}},s);
 if(fixture&&(!allowedCard(o.quote,s)||fixture.expectedTotal!==o.quote.totalCents))throw Error('Montant ou mode de livraison à vérifier.');
 if(fixture&&Object.hasOwn(fixture,'expectedMarketDate')&&fixture.expectedMarketDate!==o.quote.marketDate)throw Error('Date du marché modifiée : actualisez votre panier.');
 o.payment='card';o.status='AWAITING_CARD';o.sandbox=true;o.checkoutMerchant=cred.merchant;
 await saveOrder(o);
 try{
  const data=await sumup('','POST',{checkout_reference:o.id,amount:o.quote.totalCents/100,currency:'EUR',merchant_code:cred.merchant,description:'TEST SANDBOX RLN — aucun encaissement réel',hosted_checkout:{enabled:true},return_url:preview+route+'?webhook=1',redirect_url:preview+(fixture?'/paiement-test.html':route)+'?ref='+encodeURIComponent(o.id)},cred);
  if(typeof data.id!=='string'||!data.id)throw Error('Identifiant de paiement manquant.');
  o.checkoutId=data.id;
  if(!validDetails(data,o,cred.merchant))throw Error('La réponse SumUp ne correspond pas à la commande fictive.');
  o.checkoutUrl=checkoutLink(data.hosted_checkout_url);o.webhookTest=true;o.updatedAt=now();await saveOrder(o);
  await ordersStore().setJSON('sandbox-checkout/'+o.checkoutId,{reference:o.id});
  return {reference:o.id,token:o.token,url:o.checkoutUrl,checkoutUrl:o.checkoutUrl,status:o.status,totalCents:o.quote.totalCents};
 }catch(e){o.status='ERROR';o.updatedAt=now();await saveOrder(o);throw e;}
}
// A conditional write prevents concurrent webhook/manual checks from sending duplicate mail.
async function verify(ref,cred,source='sumup-sandbox-api',expectedCheckoutId=null){
 const store=ordersStore();
 let o=await getOrder(ref);
 if(!o||o.test!==true||o.sandbox!==true||o.payment!=='card'||o.checkoutMerchant!==cred.merchant||!o.checkoutId)throw Error('Commande Sandbox introuvable.');
 if(expectedCheckoutId&&o.checkoutId!==expectedCheckoutId)throw Error('Identifiant de paiement différent.');
 const lock='sandbox-lock/'+o.id;
 const claim=await store.setJSON(lock,{createdAt:now()},{onlyIfNew:true});
 if(!claim.modified)throw Error('Vérification déjà en cours. Réessayer.');
 try {
  o=await getOrder(ref);
  if(o.status==='PAID')return {reference:o.id,status:o.status,notification:o.emailStatus,alreadyPaid:true,source:o.history.find(x=>x.status==='PAID')?.source};
  if(o.status!=='AWAITING_CARD')return {reference:o.id,status:o.status,notification:o.emailStatus};
  const data=await sumup('/'+encodeURIComponent(o.checkoutId),'GET',null,cred);
  if(!validDetails(data,o,cred.merchant))throw Error('Vérification refusée : identifiant, référence, marchand, devise ou montant différent.');
  if(data.status==='PAID'){
   o.status='PAID';delete o.archivedAt;o.paidAt=now();o.updatedAt=now();o.history.push({status:'PAID',at:now(),source});await saveOrder(o);await sendPaidEmails(o);
  }else if(['FAILED','EXPIRED'].includes(data.status)){o.status=data.status;o.updatedAt=now();await saveOrder(o);}
  return {reference:o.id,status:o.status,sumupStatus:data.status,notification:o.emailStatus,source:o.history.find(x=>x.status==='PAID')?.source};
 }finally{await store.delete(lock);}
}
async function cartOrder(b,cred){
 if(b.accepted!==true||!['bank','cash','card'].includes(b.payment))throw Error('Commande de recette invalide.');
 if(b.payment==='card')return create(cred,b);
 const s=await getSettings(),o=buildOrder({payment:b.payment,fulfillment:b.fulfillment,cart:b.cart},s);
 if(o.quote.totalCents!==b.expectedTotal)throw Error('Montant modifié : actualisez votre panier.');
 if(Object.hasOwn(b,'expectedMarketDate')&&b.expectedMarketDate!==o.quote.marketDate)throw Error('Date du marché modifiée : actualisez votre panier.');
 await saveOrder(o);await sendRequestEmails(o);
 return {reference:o.id,token:o.token,status:o.status,totalCents:o.quote.totalCents,notification:o.requestEmailStatus};
}
const empty=statusCode=>({statusCode,headers,body:''});
async function webhook(b){
 if(b.event_type!=='CHECKOUT_STATUS_CHANGED')return empty(204);
 if(typeof b.id!=='string'||!/^[-a-zA-Z0-9_]{1,100}$/.test(b.id))return empty(400);
 const row=await ordersStore().get('sandbox-checkout/'+b.id,{type:'json'});
 // The checkout may send an event before the creation function has persisted the mapping.
 if(!row)return empty(503);
 try{
  const o=await getOrder(row.reference);
  if(!o||o.webhookTest!==true||o.checkoutId!==b.id)return empty(503);
  await verify(row.reference,credentials(),'sumup-sandbox-webhook',b.id);
  console.info('Webhook Sandbox vérifié',row.reference);
  return empty(204);
 }catch(e){console.error('Webhook Sandbox',e.message);return empty(503);}
}
// Read only: deliberately no call to SumUp and no status change.
async function readStatus(ref,cred){
 const o=await getOrder(ref);
 if(!o||o.test!==true||o.sandbox!==true||o.payment!=='card'||o.checkoutMerchant!==cred.merchant)throw Error('Commande Sandbox introuvable.');
 return {reference:o.id,status:o.status,notification:o.emailStatus,source:o.history.find(x=>x.status==='PAID')?.source||null};
}
const page=`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Test SumUp Sandbox — RLN</title><script src="https://identity.netlify.com/v1/netlify-identity-widget.js"></script><style>body{margin:0;background:#f6f3eb;color:#28362c;font:16px/1.6 system-ui}main{max-width:640px;margin:5vh auto;padding:24px}button,a.pay{display:block;background:#28362c;color:white;border:0;border-radius:5px;padding:12px 18px;font:inherit;margin:10px 0;text-decoration:none;width:fit-content}button:disabled{opacity:.5}#result{white-space:pre-wrap;overflow-wrap:anywhere}input{width:100%;padding:10px;box-sizing:border-box;font:inherit} [hidden]{display:none!important}</style></head><body><main><small>SUMUP SANDBOX — AUCUN ARGENT RÉEL</small><h1>Test du paiement par carte</h1><p>Commande fictive : un pot de printemps 500 g, retrait gratuit. Utilisez exclusivement une carte de test officielle SumUp. Ne saisissez jamais votre vraie carte.</p><button id="login">Me connecter</button><button id="create" disabled>Créer un paiement Sandbox</button><a id="pay" class="pay" hidden target="_blank" rel="noopener noreferrer">Ouvrir le paiement SumUp</a><label for="ref">Référence de commande fictive</label><input id="ref" readonly><button id="verify" disabled>Consulter le statut enregistré (sans vérification manuelle)</button><p id="result" role="status">Connexion administrateur requise.</p><p><a href="/admin.html">Retour à l’administration de test</a></p></main><script>
(()=>{const $=id=>document.getElementById(id),w=window.netlifyIdentity,ref=$('ref'),result=$('result'),pay=$('pay');let busy=false;ref.value=new URLSearchParams(location.search).get('ref')||'';try{if(!ref.value)ref.value=sessionStorage.getItem('rln-sandbox-ref')||'';}catch{}if(!w){result.textContent='Module de connexion indisponible.';return;}function refresh(){const c=!!w.currentUser();$('login').hidden=c;$('create').disabled=!c||busy;$('verify').disabled=!c||busy||!ref.value;}w.on('init',refresh);w.on('login',()=>{w.close();refresh()});w.on('logout',refresh);$('login').onclick=()=>w.open('login');async function run(action){if(busy)return;busy=true;refresh();result.textContent='Vérification en cours…';try{const token=await w.refresh();if(!token)throw Error('Connexion requise.');const r=await fetch(location.pathname,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action,reference:ref.value})});const d=await r.json();if(!r.ok)throw Error(d.error||'Échec HTTP');ref.value=d.reference;try{sessionStorage.setItem('rln-sandbox-ref',ref.value)}catch{}if(action==='create'){pay.href=d.url;pay.hidden=false;result.textContent='Paiement fictif créé : '+(d.totalCents/100).toFixed(2)+' EUR. Statut : '+d.status+'. Ouvrez la page SumUp.';}else{result.textContent='Statut : '+d.status+' | Notification : '+(d.notification||'NOT_SENT')+(d.source?' | Source : '+d.source:'');if(d.status!=='AWAITING_CARD')pay.hidden=true;}}catch(e){result.textContent='Erreur : '+e.message;}finally{busy=false;refresh();}}$('create').onclick=()=>{pay.hidden=true;run('create')};$('verify').onclick=()=>run('verify');refresh();})();
</script></body></html>`;
export default withLambda(async(event)=>{
 if(!safe())return json(409,{error:'Test bloqué : environnement de test, commandes de test activées et paiements automatiques réels désactivés requis.'});
 if(event.httpMethod==='GET')return {statusCode:200,headers:{...headers,'Content-Type':'text/html; charset=utf-8'},body:page};
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
 try{if((event.body||'').length>2000)return json(400,{error:'Requête invalide.'});const b=JSON.parse(event.body||'{}');if(event.queryStringParameters?.webhook==='1'||typeof b.event_type==='string')return await webhook(b);if(!await authorized(event))return json(403,{error:'Accès réservé à l’administrateur.'});const cred=credentials();if(b.action==='create')return json(200,await create(cred));if(b.action==='cart-order')return json(200,await cartOrder(b,cred));if(b.action==='verify')return json(200,await readStatus(b.reference,cred));if(b.action==='replay-webhook'){const o=await getOrder(b.reference);if(!o||o.test!==true||o.sandbox!==true||o.status!=='PAID'||o.checkoutMerchant!==cred.merchant||!o.checkoutId)throw Error('Seul un paiement Sandbox déjà confirmé peut être rejoué.');const result=await webhook({event_type:'CHECKOUT_STATUS_CHANGED',id:o.checkoutId});if(result.statusCode!==204)throw Error('Relecture du webhook non confirmée.');return json(200,{ok:true,...await readStatus(o.id,cred)});}return json(400,{error:'Action inconnue.'});}catch(e){console.error('Test SumUp Sandbox:',e.message);return json(502,{error:e.message||'Test indisponible.'});}
});
