import nodemailer from 'nodemailer';
import {resolve} from 'node:path';
import {getStore} from '@netlify/blobs';
import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {defaults,cleanSettings,calculate,validateCustomer,paymentMethodValid,allowedCard} from './rln-core.mjs';
export const json=(code,obj)=>({statusCode:code,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},body:JSON.stringify(obj)});
export const bad=(e,code=400)=>json(code,{error:e.message||'La demande n’a pas pu être traitée',type:e.code||'ERROR'});
export const only=(e,method)=>e.httpMethod===method;
export const inJSON=e=>{if((e.body||'').length>18000)throw new Error('Données trop volumineuses');return JSON.parse(e.body||'{}')};
// Site-wide Blobs stores are shared across deploys. Isolate preview/test data.
const production = () => (process.env.RLN_ENVIRONMENT || process.env.CONTEXT) === 'production';
const namespaced = name => production() ? name : `${name}-test`;
export function ordersStore(){return getStore({name:namespaced('rln-orders'),consistency:'strong'});}
export function settingsStore(){return getStore({name:namespaced('rln-settings'),consistency:'strong'});}
export async function getSettings(){let data=await settingsStore().get('settings',{type:'json'});return data?cleanSettings(data):defaults();}
export async function setSettings(s){await settingsStore().setJSON('settings',cleanSettings(s));}
export const now=()=>new Date().toISOString();
export const makeId=()=>`RLN-${randomUUID()}`;
// Display numbers are permanent reservations. Never use them as access tokens
// or as replacements for the UUID used by SumUp and the order store.
const parisYear=new Intl.DateTimeFormat('fr-FR',{year:'numeric',timeZone:'Europe/Paris'});
export const displayRef=o=>o.orderNumber||o.id;
export async function reserveNumber(o){
 const year=parisYear.format(new Date(o.createdAt));
 const store=ordersStore(), prefix='number/'+year+'/';
 const {blobs}=await store.list({prefix});
 // Listing is just a starting point. Only an atomic creation grants a number.
 let next=1;
 for(const {key} of blobs){
  const n=Number(key.slice(prefix.length));
  if(Number.isSafeInteger(n)&&n>=next)next=n+1;
 }
 for(let attempt=0;attempt<64;attempt++,next++){
  const suffix=String(next).padStart(3,'0');
  const result=await store.setJSON(prefix+suffix,{id:o.id},{onlyIfNew:true});
  if(result.modified===true)return 'RLN-'+year+'-'+suffix;
 }
 throw Error('Numérotation temporairement indisponible. Merci de réessayer.');
}
export const makeToken=()=>randomBytes(32).toString('hex');
export function checkToken(input,stored){if(typeof input!=='string'||typeof stored!=='string'||input.length!==stored.length)return false;return timingSafeEqual(Buffer.from(input),Buffer.from(stored));}
export async function getOrder(id){if(!/^RLN-[0-9a-f-]{36}$/i.test(id||''))return null;return await ordersStore().get(`order/${id}`,{type:'json'});}
export async function saveOrder(order){await ordersStore().setJSON(`order/${order.id}`,order);}
export const merchantEmail=()=>process.env.RLN_MAIL_TO||process.env.GMAIL_USER;
export const mailReady=()=>Boolean(merchantEmail() && ((process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) || (process.env.RESEND_API_KEY && process.env.RLN_MAIL_FROM)));
export function enabled(){return production()&&process.env.SHOP_ENABLE_ORDERS==='true'&&mailReady();}
export function readyForCard(){return enabled()&&!!process.env.SUMUP_API_KEY&&!!process.env.SUMUP_MERCHANT_CODE&&process.env.SUMUP_AUTO_PAYMENTS==='true';}
export function buildOrder(body,settings){
 if(!['bank','cash','card'].includes(body.payment)||!paymentMethodValid(body.payment,body.fulfillment))throw new Error('Mode de paiement incompatible avec la livraison');
 const customer=validateCustomer(body.customer,body.fulfillment);
 const q=calculate(body.cart,body.fulfillment,settings);
 const id=makeId();const token=makeToken();
 return {id,token,createdAt:now(),updatedAt:now(),customer,cart:body.cart,fulfillment:body.fulfillment,payment:body.payment,quote:q,status:q.needsQuote?'QUOTE_REQUIRED':body.payment==='bank'?'AWAITING_BANK':body.payment==='cash'?'AWAITING_CASH':'AWAITING_CARD',history:[{status:'CREATED',at:now()}],emailStatus:'NOT_SENT'};
}
export async function sendMail(to,subject,text,html){
 if(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD){
  const smtp=nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user:process.env.GMAIL_USER,pass:process.env.GMAIL_APP_PASSWORD.replace(/\s/g,'')},connectionTimeout:5000,socketTimeout:10000});
  return smtp.sendMail({from:{name:'Rucher de la Louve Noire',address:process.env.GMAIL_USER},to:[{address:to}],subject,text,html,attachments:html?[{filename:'entete-rucher.png',cid:'rucher-signature',path:resolve('netlify/lib/entete-rucher.png')}]:[]});
 }
 if(!process.env.RESEND_API_KEY||!process.env.RLN_MAIL_FROM)throw Error('Messagerie serveur non configurée');
 const resp=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.RLN_MAIL_FROM,to:[to],subject,text,...(html?{html:html.replace(/cid:rucher-signature/g,'https://rucherdelalouvenoire.fr/assets/entete-rucher.png')}: {})}),signal:AbortSignal.timeout(10000)});
 const result=await resp.json().catch(()=>({}));if(!resp.ok)throw Error('Envoi e-mail impossible: '+resp.status);return result;
}
async function sendOrderMail(order, kind, recipient, ...message){
 const store=ordersStore(), key='mail/'+order.id+'/'+kind;
 const claim=await store.setJSON(key,{status:'SENDING',at:now()},{onlyIfNew:true});
 if(!claim.modified){
  const receipt=await store.get(key,{type:'json'});
  if(receipt?.status==='SENT')return;
  throw Error('Envoi en cours ou résultat à vérifier dans la messagerie');
 }
 try{
  await sendMail(recipient,...message);
 }catch(e){
  if(e.code==='EAUTH'||e.code==='EENVELOPE'||e.responseCode>=400)await store.delete(key);
  throw e;
 }
 await store.setJSON(key,{status:'SENT',at:now()});
}
const eur=n=>(n/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
function formatLines(o){return Object.entries(o.cart).map(([k,v])=>`  ${k} × ${v}`).join('\n');}
function requestInstructions(o){
 if(o.payment!=='bank')return "Je vous contacterai pour la suite de votre commande.";
 if(o.quote.needsQuote||o.status==='QUOTE_REQUIRED')return "Je vous confirmerai les frais de livraison et le montant total avant tout virement. Merci d’attendre mes instructions.";
 if(o.status!=='AWAITING_BANK'||!Number.isSafeInteger(o.quote.totalCents)||o.quote.totalCents<=0)return "Merci d’attendre ma confirmation avant tout règlement.";
 const iban=(process.env.RLN_IBAN||'').replace(/\s/g,'').toUpperCase();
 if(!/^IE\d{2}SUMU\d{14}$/.test(iban)||BigInt((iban.slice(4)+iban.slice(0,4)).replace(/[A-Z]/g,c=>String(c.charCodeAt(0)-55)))%97n!==1n){
  console.warn('RLN_IBAN absent ou invalide : transmettre le RIB manuellement');
  return "Je vous enverrai mes coordonnées bancaires séparément. Merci d’attendre ce message avant tout règlement.";
 }
 return [
  'Paiement par virement bancaire',
  'Montant à virer : '+eur(o.quote.totalCents),
  'Titulaire : Vincent Cothenet',
  'Banque : SumUp Limited',
  'IBAN : '+iban.match(/.{1,4}/g).join(' '),
  'BIC : SUMUIE22XXX',
  'Référence à indiquer dans le libellé du virement : '+displayRef(o),
  '', 'Je confirmerai votre commande dès réception du virement.'
 ].join('\n');
}
export async function sendRequestEmails(o){
 // This is an acknowledgment of a REQUEST, never a proof of payment.
 const summary=`Référence : ${displayRef(o)}\nClient : ${o.customer.name}\nEmail : ${o.customer.email}\nArticles :\n${formatLines(o)}\nStatut : ${o.status}\nTotal : ${o.quote.totalCents===null?'livraison à confirmer':eur(o.quote.totalCents)}\n`;
 try{
  await sendOrderMail(o,'request-merchant',merchantEmail(),`Nouvelle demande NON PAYÉE ${displayRef(o)}`,summary);
  await sendOrderMail(o,'request-customer',o.customer.email,`Votre demande est enregistrée — ${displayRef(o)}`,`Bonjour ${o.customer.name},\n\nJ'ai reçu votre demande de commande au Rucher de la Louve Noire. Elle n'est pas encore confirmée comme payée.\n\n${summary}\n${requestInstructions(o)}\n\nVincent Cothenet`);
  o.requestEmailStatus='SENT';
 }catch(err){console.error('Emails demande en attente',o.id,err.message);o.requestEmailStatus='ERROR'}
 o.updatedAt=now();await saveOrder(o);return o;
}
function confirmationHtml(order, lines, totals, delivery) {
 const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const rows = [...lines,...totals].map(line => '<div style="padding:4px 0">'+escape(line)+'</div>').join('');
 return `<!doctype html><html lang="fr"><meta charset="utf-8"><body style="margin:0;background:#fff;color:#28251e;font:16px/1.5 Arial,sans-serif">
 <div style="max-width:480px;margin:auto;background:white">
 <div style="padding:24px;text-align:center;border-bottom:1px solid #ded4c2"><img alt="Rucher de la Louve Noire" src="cid:rucher-signature" width="341" style="max-width:100%;height:auto"></div>
 <div style="padding:0 24px 20px"><h1 style="text-align:center;font:normal 28px Georgia,serif">Merci pour votre commande !</h1>
 <p>Bonjour ${escape(order.customer.name)},</p><p>J’ai bien reçu votre commande de miel. Voici le détail de votre achat.</p>
 <p style="font-size:14px">Votre paiement est confirmé.</p>
 <div style="padding:16px;background:#f8f5ef"><strong>Commande n° ${escape(displayRef(order))}</strong>${rows}
 <div style="border-top:1px solid #cfc7b8;padding-top:10px"><strong>Total payé · ${escape(eur(order.quote.totalCents))}</strong></div></div>
 <p><strong>${escape(delivery)}</strong></p>${order.fulfillment==='handoff'?'<p>Je vous contacterai pour convenir du lieu et de l’heure du retrait dans la vallée de l’Eyrieux.</p>':''}
 <p>À bientôt,<br>Vincent Cothenet</p></div>
 <div style="text-align:center;background:#22211d;color:white;padding:12px;font-size:13px">Apiculteur récoltant aux Ollières-sur-Eyrieux<br><a style="color:#f0c86c" href="https://rucherdelalouvenoire.fr">rucherdelalouvenoire.fr</a></div>
 </div></body></html>`;
}


export async function sendPaidEmails(o){
 if(o.status!=='PAID'||!Number.isSafeInteger(o.quote.totalCents))throw Error('Paiement non confirmé');
 if(o.emailStatus==='SENT')return o;
 const content=`Commande ${displayRef(o)}\nClient : ${o.customer.name}\nEmail : ${o.customer.email}\nMode : ${o.payment}\nRéception : ${o.fulfillment}\nArticles :\n${formatLines(o)}\nProduits : ${eur(o.quote.productsCents)}\nLivraison : ${eur(o.quote.shippingCents||0)}\nTotal encaissé : ${eur(o.quote.totalCents||0)}\nAdresse : ${o.customer.address}, ${o.customer.postcode} ${o.customer.city}\nTéléphone : ${o.customer.phone}\nNotes : ${o.customer.note||''}\n`;
 try {
  // In case of partial mail failure, leave emailStatus not SENT and alert from admin.
  await sendOrderMail(o,'paid-merchant',merchantEmail(),`Commande payée ${displayRef(o)} — Rucher`,content);
  const names={printemps:'Miel de printemps',montagne:'Miel de montagne',lavande:'Miel de lavande',chataignier:'Miel de châtaignier',pate:'Pâte miel-cacahuète'};
  const lines=Object.entries(o.cart).map(([sku,n])=>{const [id,size]=sku.split(':');return n+' × '+(names[id]||id)+' · '+(size==='1000'?'1 kg':size+' g');});
  const q=o.quote, totals=['Produits : '+eur(q.subtotalCents??q.productsCents+q.discountCents),...(q.discountCents?['Remise : −'+eur(q.discountCents)]:[]),'Livraison : '+eur(q.shippingCents)];
  const delivery=o.fulfillment==='handoff'?'Retrait sur rendez-vous':o.fulfillment==='pickup'?'Retrait au marché de Saint-Sauveur-de-Montagut'+(q.marketDate?' · '+new Intl.DateTimeFormat('fr-FR',{dateStyle:'full',timeZone:'Europe/Paris'}).format(new Date(q.marketDate+'T12:00:00Z')):''):'Livraison Colissimo';
  await sendOrderMail(o,'paid-customer',o.customer.email,'Confirmation de votre commande '+displayRef(o),['Bonjour '+o.customer.name+',','Votre paiement est confirmé.',displayRef(o),...lines,...totals,'Total payé : '+eur(q.totalCents),delivery,'Vincent Cothenet'].join('\n'),confirmationHtml(o,lines,totals,delivery));
  o.emailStatus='SENT';o.emailSentAt=now();
 }catch(err){console.error('Emails commande',o.id,err.message);o.emailStatus='ERROR';o.emailErrorAt=now();}
 o.updatedAt=now();await saveOrder(o);return o;
}
export async function submitPaymentCheck(order){
 const store=ordersStore(), key='order-lock/'+order.id;
 const claim=await store.setJSON(key,{at:now()},{onlyIfNew:true});
 if(!claim.modified)throw Error('Commande en cours de vérification');
 try {
  const o=await getOrder(order.id);
  if(!o||o.checkoutId!==order.checkoutId)throw Error('Commande modifiée');
  if(o.status==='PAID'&&o.emailStatus!=='SENT')return await sendPaidEmails(o);
  return await verifyCheckout(o);
 }finally{await store.delete(key);}
}
async function verifyCheckout(o){
 if(o.payment!=='card'||!o.checkoutId)return o;
 const r=await fetch(`https://api.sumup.com/v0.1/checkouts/${encodeURIComponent(o.checkoutId)}`,{headers:{Authorization:'Bearer '+process.env.SUMUP_API_KEY},signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('SumUp indisponible : '+r.status);
 const data=await r.json();
 const valid=data?.status==='PAID'&&data.checkout_reference===o.id&&data.merchant_code===process.env.SUMUP_MERCHANT_CODE&&data.currency==='EUR'&&Math.round(Number(data.amount)*100)===o.quote.totalCents;
 if(valid&&data.id===o.checkoutId&&o.status==='AWAITING_CARD'){
  delete o.archivedAt;
  o.status='PAID';o.paidAt=now();o.history.push({status:'PAID',at:now()});await saveOrder(o);await sendPaidEmails(o);
 }else if(['FAILED','EXPIRED'].includes(data?.status)&&o.status==='AWAITING_CARD'){
  o.status=data.status;o.updatedAt=now();await saveOrder(o);
 }
 return o;
}
export function publicOrderStatus(o){return {reference:o.id,status:o.status,updatedAt:o.updatedAt,paymentMethod:o.payment,mailSent:o.emailStatus==='SENT'};}
export function adminOrder(o){const {token,...safe}=o;return safe;}
