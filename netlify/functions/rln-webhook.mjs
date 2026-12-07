import { withLambda } from '@netlify/aws-lambda-compat';
import {json,inJSON,getOrder,submitPaymentCheck} from '../lib/rln-service.mjs';
const handler=async event=>{
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
 try {const b=inJSON(event);const ref=b.checkout_reference||b.checkout?.checkout_reference||b.reference;if(!ref)return json(200,{ok:true});const o=await getOrder(ref);if(o&&o.status==='AWAITING_CARD')await submitPaymentCheck(o);}catch(e){console.error('webhook — statut vérifié par API uniquement',e.message);return json(503,{ok:false})}
 return json(200,{ok:true});
};

// Modern Netlify Function: enables zero-config Blobs runtime context.
export default withLambda(handler);
