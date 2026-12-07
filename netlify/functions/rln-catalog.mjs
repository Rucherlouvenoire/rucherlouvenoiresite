import { withLambda } from '@netlify/aws-lambda-compat';
import {json,bad,getSettings,enabled,readyForCard} from '../lib/rln-service.mjs';
import {publicCatalog} from '../lib/rln-core.mjs';
const handler=async event=>{
 if(event.httpMethod!=='GET')return json(405,{error:'Méthode refusée'});
 try{const settings=await getSettings();return json(200,{...publicCatalog(settings,enabled()&&!settings.shopPaused&&!settings.holiday),cardEnabled:readyForCard()&&!settings.shopPaused&&!settings.holiday});}
 catch(e){console.error('catalogue',e.message);return json(503,{error:'La boutique est temporairement indisponible',shopPaused:true,ordersEnabled:false})}
};

// Modern Netlify Function: enables zero-config Blobs runtime context.
export default withLambda(handler);
