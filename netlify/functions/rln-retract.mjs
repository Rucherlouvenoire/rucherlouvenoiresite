import { withLambda } from '@netlify/aws-lambda-compat';
import {json,bad,inJSON,sendMail,now} from '../lib/rln-service.mjs';
import {getStore} from '@netlify/blobs';import {randomUUID} from 'node:crypto';
const handler=async event=>{
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
 try{
  if(!process.env.RESEND_API_KEY||!process.env.RLN_MAIL_FROM||!process.env.RLN_MAIL_TO)return json(503,{error:'Formulaire temporairement indisponible. Merci d’envoyer votre demande par e-mail.'});
  const b=inJSON(event);if(b.website)return json(200,{ok:true});
  const str=(name,max)=>{if(typeof b[name]!=='string'||b[name].length>max)throw Error('Champ invalide');return b[name].trim()};
  const name=str('name',120),email=str('email',200),reference=str('reference',140),products=str('products',1500);
  if(name.length<2||!/^\S+@\S+\.\S+$/.test(email)||!reference||!products)throw Error('Merci de remplir les champs obligatoires');
  const receivedDate=String(b.receivedDate||'').slice(0,20),date=now(),id=randomUUID();
  const data={id,date,name,email,reference,products,receivedDate};await getStore({name:process.env.CONTEXT==='production'?'rln-retractations':'rln-retractations-test',consistency:'strong'}).setJSON(id,data);
  const content=`Déclaration de rétractation du ${date}\nNom : ${name}\nE-mail : ${email}\nCommande : ${reference}\nProduits : ${products}\nRéception : ${receivedDate||'non renseignée'}\n`;
  await sendMail(process.env.RLN_MAIL_TO,'Rétractation — '+reference,content);
  await sendMail(email,'Accusé de réception de votre rétractation — Rucher de la Louve Noire',`Bonjour,\n\nJe vous confirme avoir reçu votre déclaration de rétractation le ${date}.\n\n${content}\nVotre demande sera examinée selon les dispositions légales applicables. Cet accusé de réception ne conditionne pas l’exercice de votre droit.\n\nVincent Cothenet\nRucher de la Louve Noire`);
  return json(200,{ok:true,receivedAt:date,receiptId:id});
 }catch(err){console.error('retractation',err.message);return bad(err,503)}
};

// Modern Netlify Function: enables zero-config Blobs runtime context.
export default withLambda(handler);
