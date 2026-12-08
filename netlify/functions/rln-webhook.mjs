import {withLambda} from '@netlify/aws-lambda-compat';
import {json,inJSON,ordersStore,getOrder,submitPaymentCheck} from '../lib/rln-service.mjs';
export default withLambda(async event=>{
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
 try{
  const b=inJSON(event);
  let ref=b.checkout_reference||b.checkout?.checkout_reference||b.reference;
  if(b.event_type==='CHECKOUT_STATUS_CHANGED'){
   if(!/^[a-zA-Z0-9-]{1,80}$/.test(b.id||''))return json(400,{ok:false});
   const row=await ordersStore().get('checkout/'+b.id,{type:'json'});
   if(!row)return json(503,{ok:false});
   ref=row.reference;
  }
  if(!ref)return json(200,{ok:true});
  const o=await getOrder(ref);
  if(o?.payment==='card'&&(!b.id||o.checkoutId===b.id)&&['AWAITING_CARD','PAID'].includes(o.status)){
   await submitPaymentCheck(o);
  }
  return json(200,{ok:true});
 }catch(e){console.error('Vérification SumUp',e.message);return json(503,{ok:false});}
});
