import {getStore} from '@netlify/blobs';
import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {defaults,cleanSettings,calculate,validateCustomer,paymentMethodValid,allowedCard} from './rln-core.mjs';
export const json=(code,obj)=>({statusCode:code,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},body:JSON.stringify(obj)});
export const bad=(e,code=400)=>json(code,{error:e.message||'La demande n’a pas pu être traitée',type:e.code||'ERROR'});
export const only=(e,method)=>e.httpMethod===method;
export const inJSON=e=>{if((e.body||'').length>18000)throw new Error('Données trop volumineuses');return JSON.parse(e.body||'{}')};
// Site-wide Blobs stores are shared across deploys. Isolate preview/test data.
const namespaced = name => process.env.CONTEXT === 'production' ? name : `${name}-test`;
export function ordersStore(){return getStore({name:namespaced('rln-orders'),consistency:'strong'});}
export function settingsStore(){return getStore({name:namespaced('rln-settings'),consistency:'strong'});}
export async function getSettings(){let data=await settingsStore().get('settings',{type:'json'});return data?cleanSettings(data):defaults();}
export async function setSettings(s){await settingsStore().setJSON('settings',cleanSettings(s));}
export const now=()=>new Date().toISOString();
export const makeId=()=>`RLN-${randomUUID()}`;
export const makeToken=()=>randomBytes(32).toString('hex');
export function checkToken(input,stored){if(typeof input!=='string'||typeof stored!=='string'||input.length!==stored.length)return false;return timingSafeEqual(Buffer.from(input),Buffer.from(stored));}
export async function getOrder(id){if(!/^RLN-[0-9a-f-]{36}$/i.test(id||''))return null;return await ordersStore().get(`order/${id}`,{type:'json'});}
export async function saveOrder(order){await ordersStore().setJSON(`order/${order.id}`,order);}
export function enabled(){return process.env.SHOP_ENABLE_ORDERS==='true'&&!!process.env.RESEND_API_KEY&&!!process.env.RLN_MAIL_FROM&&!!process.env.RLN_MAIL_TO;}
export function readyForCard(){return enabled()&&!!process.env.SUMUP_API_KEY&&!!process.env.SUMUP_MERCHANT_CODE&&process.env.SUMUP_AUTO_PAYMENTS==='true';}
export function buildOrder(body,settings){
 if(!['bank','cash','card'].includes(body.payment)||!paymentMethodValid(body.payment,body.fulfillment))throw new Error('Mode de paiement incompatible avec la livraison');
 const customer=validateCustomer(body.customer,body.fulfillment);
 const q=calculate(body.cart,body.fulfillment,settings);
 const id=makeId();const token=makeToken();
 return {id,token,createdAt:now(),updatedAt:now(),customer,cart:body.cart,fulfillment:body.fulfillment,payment:body.payment,quote:q,status:q.needsQuote?'QUOTE_REQUIRED':body.payment==='bank'?'AWAITING_BANK':body.payment==='cash'?'AWAITING_CASH':'AWAITING_CARD',history:[{status:'CREATED',at:now()}],emailStatus:'NOT_SENT'};
}
export async function sendMail(to,subject,text){
 if(!process.env.RESEND_API_KEY||!process.env.RLN_MAIL_FROM)throw Error('Messagerie serveur non configurée');
 const resp=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.RLN_MAIL_FROM,to:[to],subject,text}),signal:AbortSignal.timeout(10000)});
 const result=await resp.json().catch(()=>({}));if(!resp.ok)throw Error('Envoi e-mail impossible: '+resp.status);return result;
}
const eur=n=>(n/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
function formatLines(o){return Object.entries(o.cart).map(([k,v])=>`  ${k} × ${v}`).join('\n');}
export async function sendRequestEmails(o){
 // This is an acknowledgment of a REQUEST, never a proof of payment.
 const summary=`Référence : ${o.id}\nClient : ${o.customer.name}\nEmail : ${o.customer.email}\nArticles :\n${formatLines(o)}\nStatut : ${o.status}\nTotal : ${o.quote.totalCents===null?'livraison à confirmer':eur(o.quote.totalCents)}\n`;
 try{
  await sendMail(process.env.RLN_MAIL_TO,`Nouvelle demande NON PAYÉE ${o.id}`,summary);
  await sendMail(o.customer.email,`Votre demande est enregistrée — ${o.id}`,`Bonjour ${o.customer.name},\n\nJ'ai reçu votre demande de commande au Rucher de la Louve Noire. Elle n'est pas encore confirmée comme payée.\n\n${summary}\nJe vous contacterai pour la suite, les coordonnées de virement le cas échéant, ou le devis de livraison nécessaire. Ne procédez à aucun règlement Bitcoin sans avoir reçu mes instructions personnelles.\n\nVincent Cothenet`);
  o.requestEmailStatus='SENT';
 }catch(err){console.error('Emails demande en attente',o.id,err.message);o.requestEmailStatus='ERROR'}
 o.updatedAt=now();await saveOrder(o);return o;
}
export async function sendPaidEmails(o){
 if(o.emailStatus==='SENT')return o;
 const content=`Commande ${o.id}\nClient : ${o.customer.name}\nEmail : ${o.customer.email}\nMode : ${o.payment}\nRéception : ${o.fulfillment}\nArticles :\n${formatLines(o)}\nProduits : ${eur(o.quote.productsCents)}\nLivraison : ${eur(o.quote.shippingCents||0)}\nTotal encaissé : ${eur(o.quote.totalCents||0)}\nAdresse : ${o.customer.address}, ${o.customer.postcode} ${o.customer.city}\nTéléphone : ${o.customer.phone}\nNotes : ${o.customer.note||''}\n`;
 try {
  // In case of partial mail failure, leave emailStatus not SENT and alert from admin.
  await sendMail(process.env.RLN_MAIL_TO,`Commande payée ${o.id} — Rucher`,content);
  await sendMail(o.customer.email,`Paiement confirmé — ${o.id}`,`Bonjour ${o.customer.name},\n\nJe vous confirme la réception du paiement pour votre commande ${o.id}.\n\n${formatLines(o)}\nTotal : ${eur(o.quote.totalCents||0)}.\n\nJe vous contacterai pour la suite de la préparation et de la livraison.\n\nVincent Cothenet\nRucher de la Louve Noire\nhttps://rucherdelalouvenoire.fr`);
  o.emailStatus='SENT';o.emailSentAt=now();
 }catch(err){console.error('Emails commande',o.id,err.message);o.emailStatus='ERROR';o.emailErrorAt=now();}
 o.updatedAt=now();await saveOrder(o);return o;
}
export async function submitPaymentCheck(o){
 if(o.payment!=='card'||!o.checkoutId)return o;
 const r=await fetch(`https://api.sumup.com/v0.1/checkouts/${encodeURIComponent(o.checkoutId)}`,{headers:{Authorization:'Bearer '+process.env.SUMUP_API_KEY},signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('SumUp indisponible : '+r.status);
 const data=await r.json();
 const valid=data?.status==='PAID'&&data.checkout_reference===o.id&&data.merchant_code===process.env.SUMUP_MERCHANT_CODE&&data.currency==='EUR'&&Math.round(Number(data.amount)*100)===o.quote.totalCents;
 if(valid&&o.status!=='PAID'){
  o.status='PAID';o.paidAt=now();o.history.push({status:'PAID',at:now()});await saveOrder(o);await sendPaidEmails(o);
 }else if(['FAILED','EXPIRED'].includes(data?.status)&&o.status==='AWAITING_CARD'){
  o.status=data.status;o.updatedAt=now();await saveOrder(o);
 }
 return o;
}
export function publicOrderStatus(o){return {reference:o.id,status:o.status,updatedAt:o.updatedAt,paymentMethod:o.payment,mailSent:o.emailStatus==='SENT'};}
export function adminOrder(o){const {token,...safe}=o;return safe;}
