import {json,bad,inJSON,getSettings,setSettings,ordersStore,getOrder,saveOrder,sendPaidEmails,adminOrder,now,enabled} from '../lib/rln-service.mjs';
import {cleanSettings} from '../lib/rln-core.mjs';
// Legacy Netlify Functions handler: Identity widget passes a bearer JWT.
// Netlify verifies that token before exposing context.clientContext.user.
// Never decode an unverified Authorization header or trust roles sent by the browser.
function permitted(context){
 const user=context?.clientContext?.user;
 if(!user)return false;
 const email=String(user.email||'').trim().toLowerCase();
 const roles=user.app_metadata?.roles||user.appMetadata?.roles||user.roles||[];
 return !!process.env.RLN_ADMIN_EMAIL && email===process.env.RLN_ADMIN_EMAIL.trim().toLowerCase() && Array.isArray(roles)&&roles.includes('admin');
}
export const handler=async (event, context)=>{
 try{
  if(!permitted(context))return json(403,{error:'Accès réservé à l’administrateur du Rucher de la Louve Noire'});
  if(event.httpMethod==='GET'){
   const settings=await getSettings();
   const rows=await ordersStore().list({prefix:'order/'});
   const orders=[];
   for(const row of rows.blobs.slice(0,100)){const o=await ordersStore().get(row.key,{type:'json'});if(o)orders.push(adminOrder(o));}
   orders.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
   return json(200,{settings,orders:orders.slice(0,50),systemConfigured:enabled()});
  }
  if(event.httpMethod==='POST'){
   const b=inJSON(event);
   if(b.action==='save-settings'){
     const old=await getSettings();const updated=cleanSettings({...b.settings,revision:old.revision+1});await setSettings(updated);return json(200,{ok:true,settings:updated});
   }
   if(b.action==='resend-paid-mail'){const o=await getOrder(b.reference);if(!o||o.status!=='PAID')return json(409,{error:'Commande non payée'});o.emailStatus='NOT_SENT';await sendPaidEmails(o);return json(200,{ok:o.emailStatus==='SENT',order:adminOrder(o)});}
   if(b.action==='order-status'){
     const o=await getOrder(b.reference);if(!o)return json(404,{error:'Commande introuvable'});
     if(!['PAID','CANCELLED'].includes(b.status))return json(400,{error:'Statut interdit'});
     if(b.status==='PAID'){
       if(o.payment==='card')return json(400,{error:'Le paiement par carte ne peut être confirmé que par l’API SumUp'});
       if(!['AWAITING_BANK','AWAITING_CASH'].includes(o.status))return json(409,{error:'Commande non éligible à cette confirmation'});
     }
     if(b.status==='CANCELLED'&&o.status==='PAID')return json(409,{error:'Remboursement à traiter séparément'});
     o.status=b.status;o.updatedAt=now();o.history.push({status:b.status,at:now(),source:'admin'});await saveOrder(o);
     if(b.status==='PAID')await sendPaidEmails(o);
     return json(200,{ok:true,order:adminOrder(o)});
   }
   return json(400,{error:'Action inconnue'});
  }
  return json(405,{error:'Méthode refusée'});
 }catch(err){console.error('admin',err.message);return bad(err,500)}
};
