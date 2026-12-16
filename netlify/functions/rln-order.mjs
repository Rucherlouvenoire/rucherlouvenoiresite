import { withLambda } from '@netlify/aws-lambda-compat';
import {json,bad,inJSON,getSettings,enabled,readyForCard,ordersStore,saveOrder,buildOrder,reserveNumber,now,sendRequestEmails} from '../lib/rln-service.mjs';
import {allowedCard} from '../lib/rln-core.mjs';
const handler=async event=>{
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
 if(!enabled())return json(503,{error:'Les commandes ne sont pas encore ouvertes. Contactez-moi pour commander.'});
 let o,initialLock;
 try{
  const b=inJSON(event);if(b.website)throw Error('Demande invalide');const s=await getSettings();o=buildOrder(b,s);
  if((Object.hasOwn(b,'expectedTotal')&&b.expectedTotal!==o.quote.totalCents)||(Object.hasOwn(b,'expectedMarketDate')&&b.expectedMarketDate!==o.quote.marketDate))return json(409,{error:'Les conditions ont changé. Vérifiez le récapitulatif actualisé.'});
  if(o.payment==='card'&&(!readyForCard()||!allowedCard(o.quote,s)))return json(409,{error:'Le montant de livraison doit d’abord être confirmé ou le paiement par carte n’est pas encore disponible. Choisissez le virement ou contactez-moi.'});
  o.orderNumber=await reserveNumber(o);
  // Prevent a concurrent admin action from being overwritten by the first email attempt.
  if(o.payment==='bank'){
   const key='order-lock/'+o.id;
   const claim=await ordersStore().setJSON(key,{createdAt:now()},{onlyIfNew:true});
   if(!claim.modified)return json(409,{error:'Commande déjà en cours.'});
   initialLock=key;
  }
  await saveOrder(o);
  if(o.payment==='card'){
   const checkoutBody={checkout_reference:o.id,amount:o.quote.totalCents/100,currency:'EUR',merchant_code:process.env.SUMUP_MERCHANT_CODE,description:'Rucher de la Louve Noire — '+o.orderNumber,hosted_checkout:{enabled:true},redirect_url:`https://rucherdelalouvenoire.fr/paiement.html?ref=${encodeURIComponent(o.id)}`,return_url:'https://rucher-louve-noire-site.netlify.app/.netlify/functions/rln-webhook'};
   const r=await fetch('https://api.sumup.com/v0.1/checkouts',{method:'POST',headers:{Authorization:'Bearer '+process.env.SUMUP_API_KEY,'Content-Type':'application/json'},body:JSON.stringify(checkoutBody),signal:AbortSignal.timeout(12000)});
   const data=await r.json().catch(()=>({}));
   if(!r.ok||!data?.id||!/^https:\/\//.test(data.hosted_checkout_url||''))throw Error('Paiement indisponible, aucune somme encaissée');
   const u=new URL(data.hosted_checkout_url);if(u.hostname!=='checkout.sumup.com'&&!u.hostname.endsWith('.sumup.com'))throw Error('Adresse SumUp inattendue');
   o.checkoutId=data.id;o.checkoutUrl=data.hosted_checkout_url;o.updatedAt=now();await saveOrder(o);
   await ordersStore().setJSON('checkout/'+o.checkoutId,{reference:o.id});
  }
  if(o.payment!=='card') await sendRequestEmails(o);
  // Card returns must match the UUID in the redirect and session storage.
  return json(200,{reference:o.payment==='card'?o.id:o.orderNumber,orderNumber:o.orderNumber,token:o.token,status:o.status,payment:o.payment,checkoutUrl:o.checkoutUrl||null,quote:o.quote,message:o.quote.needsQuote?'Devis de livraison à confirmer avant tout règlement.':'Demande enregistrée. Aucun paiement ne doit être considéré comme confirmé à ce stade.'});
 }catch(e){if(o?.orderNumber){o.status='ERROR';o.updatedAt=now();await saveOrder(o).catch(()=>{})}console.error('creation commande',e.message);return bad(e,503)}
 finally{if(initialLock)await ordersStore().delete(initialLock).catch(e=>console.error('Verrou commande',e.message))}
};

// Modern Netlify Function: enables zero-config Blobs runtime context.
export default withLambda(handler);
