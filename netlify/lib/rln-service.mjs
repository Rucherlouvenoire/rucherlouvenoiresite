import nodemailer from 'nodemailer';
import {getStore} from '@netlify/blobs';
import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {defaults,cleanSettings,calculate,validateCustomer,paymentMethodValid} from './rln-core.mjs';
export const json=(code,obj)=>({statusCode:code,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},body:JSON.stringify(obj)});
export const bad=(e,code=400)=>json(code,{error:e.message||'La demande n’a pas pu être traitée',type:e.code||'ERROR'});
export const only=(e,method)=>e.httpMethod===method;
export const inJSON=e=>{if((e.body||'').length>18000)throw new Error('Données trop volumineuses');return JSON.parse(e.body||'{}')};
// Temporary preview-only integration. Do not merge this version into main.
const preview='https://deploy-preview-2--rucher-louve-noire-site.netlify.app';
const safeTest=()=>process.env.RLN_ENVIRONMENT==='test'&&process.env.SUMUP_AUTO_PAYMENTS==='false';
const namespaced=name=>{if(!safeTest())throw Error('Version de test : accès aux données bloqué hors prévisualisation');return `${name}-preview-v2`;};
export function ordersStore(){return getStore({name:namespaced('rln-orders'),consistency:'strong'});}
export function settingsStore(){return getStore({name:namespaced('rln-settings'),consistency:'strong'});}
export async function getSettings(){let data=await settingsStore().get('settings',{type:'json'});return data?cleanSettings(data):defaults();}
export async function setSettings(s){await settingsStore().setJSON('settings',cleanSettings(s));}
export const now=()=>new Date().toISOString();
export const makeId=()=>`RLN-${randomUUID()}`;
export const makeToken=()=>randomBytes(32).toString('hex');
export function checkToken(input,stored){if(typeof input!=='string'||typeof stored!=='string'||input.length!==stored.length)return false;const a=Buffer.from(input),b=Buffer.from(stored);return a.length===b.length&&timingSafeEqual(a,b);}
export async function getOrder(id){if(!/^RLN-[0-9a-f-]{36}$/i.test(id||''))return null;return await ordersStore().get(`order/${id}`,{type:'json'});}
export async function saveOrder(order){await ordersStore().setJSON(`order/${order.id}`,order);}
export function enabled(){return safeTest()&&process.env.SHOP_ENABLE_ORDERS==='true';}
// No SumUp calls from the new order flow in this version, including status checks.
export function readyForCard(){return false;}
export function buildOrder(body,settings){
 if(!['bank','cash'].includes(body.payment)||!paymentMethodValid(body.payment,body.fulfillment))throw new Error('Mode de paiement incompatible ou désactivé pour ce test');
 // Fixed synthetic identity: never store real customer details in this test flow.
 const customer=validateCustomer({name:'Client fictif TEST RLN',email:'test@example.invalid',phone:'',address:'Adresse fictive',postcode:'00000',city:'Ville fictive',note:'Simulation — ne rien expédier'},body.fulfillment);
 const q=calculate(body.cart,body.fulfillment,settings);
 const id=makeId();const token=makeToken();
 return {id,token,createdAt:now(),updatedAt:now(),customer,cart:body.cart,fulfillment:body.fulfillment,payment:body.payment,quote:q,status:q.needsQuote?'QUOTE_REQUIRED':body.payment==='bank'?'AWAITING_BANK':'AWAITING_CASH',history:[{status:'CREATED',at:now()}],emailStatus:'NOT_SENT',requestEmailStatus:'NOT_SENT',test:true};
}
const eur=n=>(n/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
// Preview only: no real customer email, no real delivery address.
function customerEmailPreview(o){
 if(o.status!=='PAID')return null;
 const names={printemps:'Miel de printemps',lavande:'Miel de lavande',montagne:'Miel de montagne',chataignier:'Miel de châtaignier',pate:'Pâte miel-cacahuète'};
 const lines=Object.entries(o.cart||{}).map(([sku,n])=>{const [id,size]=sku.split(':');return `${n} × ${names[id]||id} ${size==='1000'?'1 kg':size+' g'}`;});
 const q=o.quote, amount=n=>Number.isFinite(n)?eur(n):'À confirmer';
 const market=q.marketDate?new Intl.DateTimeFormat('fr-FR',{dateStyle:'full',timeZone:'Europe/Paris'}).format(new Date(q.marketDate+'T12:00:00Z')):'Prochaine date à confirmer';
 const delivery=o.fulfillment==='pickup'?'Retrait au marché de Saint-Sauveur-de-Montagut — '+market:o.fulfillment==='handoff'?'Remise sur rendez-vous — à convenir':'Livraison Colissimo';
 return {subject:'[SIMULATION TEST] Confirmation de votre commande '+o.id,body:['Bonjour,','Merci pour votre commande au Rucher de la Louve Noire.','Votre paiement a été confirmé (simulation).','Référence : '+o.id,...lines,'Produits avant remise : '+amount(q.subtotalCents??(q.productsCents+q.discountCents)),...(q.discountCents?['Remise : −'+amount(q.discountCents),'Produits après remise : '+amount(q.productsCents)]:[]),'Livraison : '+amount(q.shippingCents),'Total : '+amount(q.totalCents),delivery,'À bientôt,','Rucher de la Louve Noire'].join('\n')};
}
async function submitNotification(o,kind){
 if(!enabled()||o.test!==true)throw Error('Notification hors test bloquée');
 if(kind==='PAID_TEST'&&o.status!=='PAID')throw Error('Statut de test non confirmé');
 if(kind==='REQUEST_TEST'&&!['AWAITING_BANK','AWAITING_CASH','QUOTE_REQUIRED'].includes(o.status))throw Error('Statut demande inattendu');
 // The public Forms endpoint is not a trusted payment ledger. Include no PII or token.
 const label=kind==='PAID_TEST'?'SIMULATION DE PAIEMENT CONFIRMÉ — AUCUN ENCAISSEMENT':'DEMANDE DE TEST NON PAYÉE';
 const message=`${label}\nRéférence : ${o.id}\nMode : ${o.payment}\nStatut : ${o.status}\nTotal simulé : ${o.quote.totalCents===null?'livraison à confirmer':eur(o.quote.totalCents)}\nVérifier la commande dans l’administration de test. Ce courriel ne constitue pas une preuve de paiement.`;
 const client=kind==='PAID_TEST'?customerEmailPreview(o):null;
 const notification=message;
 const body=new URLSearchParams({'form-name':'rln-notification-test','robot-field':'',name:o.id,message:notification});
 const target=preview+'/test-notification-recue.html';
 const response=await fetch(target,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body.toString(),redirect:'manual',signal:AbortSignal.timeout(10000)});
 let accepted=response.ok;
 if([302,303].includes(response.status)){const location=response.headers.get('location');accepted=!!location&&new URL(location,target).origin===preview&&new URL(location,target).pathname==='/test-notification-recue.html';}
 if(!accepted)throw Error('Netlify Forms : réponse HTTP '+response.status);
}
export async function sendRequestEmails(o){
 try{await submitNotification(o,'REQUEST_TEST');o.requestEmailStatus='SUBMITTED';}catch(err){console.error('Notification demande',o.id,err.message);o.requestEmailStatus='ERROR';}
 o.updatedAt=now();await saveOrder(o);return o;
}
const testRecipient='rucherdelalouvenoire@gmail.com';
async function sendCustomerTest(o){
 if(!enabled()||o.test!==true||o.status!=='PAID')throw Error('Envoi hors test bloqué');
 if(o.customerMailStatus)return;
 const user=(process.env.GMAIL_USER||'').trim().toLowerCase(),pass=(process.env.GMAIL_APP_PASSWORD||'').replace(/\s/g,'');
 if(user!==testRecipient||!pass){o.customerMailStatus='NOT_CONFIGURED';await saveOrder(o);return;}
 // Persist the attempt before SMTP. Never retry automatically after an uncertain result.
 o.customerMailStatus='SENDING';await saveOrder(o);
 const mail=customerEmailPreview(o);
 const transport=nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user,pass},connectionTimeout:5000,greetingTimeout:5000,socketTimeout:8000});
 try{
  const result=await transport.sendMail({from:{name:'Rucher de la Louve Noire — TEST',address:user},to:testRecipient,subject:mail.subject,text:mail.body,messageId:'<'+o.id+'@rucherdelalouvenoire.fr>'});
  o.customerMailStatus=result.accepted?.length?'SENT':'UNCERTAIN';
 }catch{console.error('SMTP test non confirmé',o.id);o.customerMailStatus='UNCERTAIN';}
 o.updatedAt=now();await saveOrder(o);
}
export async function sendPaidEmails(o){
 if(o.status!=='PAID')throw Error('Statut non confirmé');
 if(o.emailStatus!=='SUBMITTED'&&o.emailStatus!=='SENT'){
 try{await submitNotification(o,'PAID_TEST');o.emailStatus='SUBMITTED';o.notificationSubmittedAt=now();}catch(err){console.error('Notification paiement test',o.id,err.message);o.emailStatus='ERROR';o.emailErrorAt=now();}
 o.updatedAt=now();await saveOrder(o);
 }
 await sendCustomerTest(o);return o;
}
// Preserve the export expected by rln-retract; this unrelated feature is not tested here.
export async function sendMail(){throw Error('Envoi client désactivé dans cette version de test');}
export async function submitPaymentCheck(o){return o;}
export function publicOrderStatus(o){return {reference:o.id,status:o.status,updatedAt:o.updatedAt,paymentMethod:o.payment,mailSent:false,notificationSubmitted:o.emailStatus==='SUBMITTED',marketDate:o.fulfillment==='pickup'?(o.quote.marketDate??null):null,fulfillment:o.fulfillment,test:true};}
export function adminOrder(o){const {token,...safe}=o;return {...safe,customerEmailPreview:customerEmailPreview(o)};}
