import { withLambda } from '@netlify/aws-lambda-compat';
import {json,bad,getSettings,inJSON,enabled,readyForCard} from '../lib/rln-service.mjs';
import {calculate,allowedCard} from '../lib/rln-core.mjs';
const handler=async event=>{
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
 try {const b=inJSON(event),s=await getSettings(),q=calculate(b.cart,b.fulfillment,s);return json(200,{...q,ordersEnabled:enabled(),cardEligible:readyForCard()&&allowedCard(q,s)});}
 catch(e){return bad(e,e.code==='PAUSED'?409:400)}
};

// Modern Netlify Function: enables zero-config Blobs runtime context.
export default withLambda(handler);
