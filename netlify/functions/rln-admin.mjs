import { withLambda } from '@netlify/aws-lambda-compat';
import { getUser } from '@netlify/identity';
import {json,bad,inJSON,getSettings,setSettings,ordersStore,getOrder,saveOrder,sendPaidEmails,sendRequestEmails,adminOrder,now,enabled} from '../lib/rln-service.mjs';
import {cleanSettings} from '../lib/rln-core.mjs';
// Version de test : ne pas fusionner dans main.
const safe=()=>process.env.RLN_ENVIRONMENT==='test'&&process.env.SUMUP_AUTO_PAYMENTS==='false';
function permitted(user){
 const email=String(user?.email||'').trim().toLowerCase();
 const roles=user?.app_metadata?.roles||user?.roles||[];
 return !!process.env.RLN_ADMIN_EMAIL && email===process.env.RLN_ADMIN_EMAIL.trim().toLowerCase() && Array.isArray(roles)&&roles.includes('admin');
}
async function verifiedIdentityUser(event){
 const sessionUser=await getUser();
 if(sessionUser)return {email:sessionUser.email,roles:sessionUser.roles||[]};
 const header=event.headers?.authorization||event.headers?.Authorization||'';
 if(!/^Bearer [a-zA-Z0-9._~+/-]+={0,2}$/.test(header))return null;
 const response=await fetch('https://rucher-louve-noire-site.netlify.app/.netlify/identity/user',{method:'GET',headers:{Authorization:header},redirect:'error',signal:AbortSignal.timeout(7000)});
 if(!response.ok)return null;
 return await response.json();
}
const submitted=s=>['SUBMITTED','SENT'].includes(s);
const archivable=o=>o.payment==='card'&&['AWAITING_CARD','FAILED','EXPIRED','CANCELLED','ERROR'].includes(o.status);
const pending=s=>['AWAITING_BANK','AWAITING_CASH','QUOTE_REQUIRED'].includes(s);
async function withOrderLock(ref,fn){
 const initial=await getOrder(ref);
 if(!initial||initial.test!==true)return json(404,{error:'Commande de test introuvable'});
 const store=ordersStore(), key='sandbox-lock/'+initial.id;
 const claim=await store.setJSON(key,{createdAt:now()},{onlyIfNew:true});
 if(!claim.modified)return json(409,{error:'Une opération est déjà en cours pour cette commande.'});
 try{
  const o=await getOrder(ref);
  if(!o||o.test!==true)return json(404,{error:'Commande de test introuvable'});
  return await fn(o);
 }finally{await store.delete(key);}
}
export default withLambda(async(event)=>{
 if(!safe())return json(409,{error:'Administration de test uniquement.'});
 try{
  let user=null;try{user=await verifiedIdentityUser(event);}catch(e){console.error('Identity',e.message);}
  if(!permitted(user))return json(403,{error:'Accès réservé à l’administrateur du Rucher de la Louve Noire'});
  if(event.httpMethod==='GET'){
   const settings=await getSettings(), store=ordersStore(), orders=[];
   const rows=await store.list({prefix:'order/'});
   for(const row of rows.blobs.slice(0,100)){const o=await store.get(row.key,{type:'json'});if(o?.test===true)orders.push(adminOrder(o));}
   orders.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
   return json(200,{settings,orders:orders.filter(o=>!o.archivedAt||o.status==='PAID').slice(0,50),archivedOrders:orders.filter(o=>o.archivedAt&&o.status!=='PAID').slice(0,50),systemConfigured:enabled(),test:true});
  }
  if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
  const b=inJSON(event);
  if(b.action==='save-settings'){
   const old=await getSettings(), updated=cleanSettings({...b.settings,revision:old.revision+1});await setSettings(updated);return json(200,{ok:true,settings:updated});
  }
  if(['archive-order','restore-order'].includes(b.action))return await withOrderLock(b.reference,async o=>{
   if(b.action==='archive-order'){if(!archivable(o))return json(409,{error:'Seules les commandes carte non payées peuvent être archivées.'});o.archivedAt=o.archivedAt||now();}
   else delete o.archivedAt;
   o.updatedAt=now();await saveOrder(o);return json(200,{ok:true,order:adminOrder(o)});
  });
  if(['resend-paid-mail','retry-request-notification','order-status'].includes(b.action)){
   if(!enabled())return json(409,{error:'Commandes de test désactivées'});
   return await withOrderLock(b.reference,async o=>{
    if(b.action==='resend-paid-mail'){
     if(o.status!=='PAID')return json(409,{error:'Commande non payée'});
     if(submitted(o.emailStatus))return json(200,{ok:true,alreadySubmitted:true,order:adminOrder(o)});
     await sendPaidEmails(o);return json(200,{ok:submitted(o.emailStatus),order:adminOrder(o)});
    }
    if(b.action==='retry-request-notification'){
     if(!pending(o.status))return json(409,{error:'Demande non éligible'});
     if(submitted(o.requestEmailStatus))return json(200,{ok:true,alreadySubmitted:true,order:adminOrder(o)});
     await sendRequestEmails(o);return json(200,{ok:submitted(o.requestEmailStatus),order:adminOrder(o)});
    }
    if(b.status!=='PAID')return json(400,{error:'Seule la confirmation de paiement manuel est autorisée dans cette interface de test'});
    if(!['bank','cash'].includes(o.payment)||!['AWAITING_BANK','AWAITING_CASH'].includes(o.status))return json(409,{error:'Paiement non éligible à une confirmation manuelle'});
    o.status='PAID';o.paidAt=now();o.updatedAt=now();o.history.push({status:'PAID',at:now(),source:'admin-test'});await saveOrder(o);await sendPaidEmails(o);
    return json(200,{ok:true,order:adminOrder(o)});
   });
  }
  return json(400,{error:'Action inconnue'});
 }catch(err){console.error('admin test',err.message);return bad(err,500);}
});
