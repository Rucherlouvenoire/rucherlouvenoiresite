import { withLambda } from '@netlify/aws-lambda-compat';
import {json,getOrder,checkToken,publicOrderStatus,submitPaymentCheck} from '../lib/rln-service.mjs';
const handler=async event=>{
 if(event.httpMethod!=='GET')return json(405,{error:'Méthode refusée'});
 const o=await getOrder(event.queryStringParameters?.ref);if(!o||!checkToken(event.queryStringParameters?.token,o.token))return json(404,{error:'Commande introuvable'});
 try {if(o.status==='AWAITING_CARD')await submitPaymentCheck(o);}catch(err){console.error('confirmation paiement',err.message)}
 return json(200,publicOrderStatus(o));
};

// Modern Netlify Function: enables zero-config Blobs runtime context.
export default withLambda(handler);
