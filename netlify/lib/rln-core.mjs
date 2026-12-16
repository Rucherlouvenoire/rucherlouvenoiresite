// Rucher de la Louve Noire — source of truth for products and totals.
// This module must never use prices supplied by a browser.
export const HONEYS = ['printemps','lavande','montagne','chataignier'];
export const SKUS = [...HONEYS.flatMap(h => [`${h}:500`, `${h}:1000`]), 'pate:250'];
const basePrices=Object.fromEntries(SKUS.map(k=>[k,k==='pate:250'?600:k.endsWith(':1000')?1600:850]));
export function defaults(){return {shopPaused:true,holiday:false,holidayMessage:'Les commandes sont temporairement suspendues. Vous pouvez me contacter pour toute question.',resumeDate:'',nextMarket:'2027-01-09',marketExceptions:'',prices:{...basePrices},available:Object.fromEntries(SKUS.map(k=>[k,true])),shippingRatesApproved:false,maxPots:Number.MAX_SAFE_INTEGER,revision:1};}
export function cleanSettings(v){
 const d=defaults();if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Paramètres invalides');
 const prices={...d.prices};
 for(const sku of SKUS){const n=v.prices?.[sku]??prices[sku]; if(!Number.isSafeInteger(n)||n<100||n>25000)throw new Error('Prix invalide : '+sku); prices[sku]=n;}
 // Discounts are applied by format. Prices within a format must match to retain 5% offer.
 for(const size of ['500','1000'])if(new Set(HONEYS.map(h=>prices[`${h}:${size}`])).size!==1)throw new Error('Prix différents par variété : remises à revoir');
 const available={};for(const sku of SKUS)available[sku]=v.available?.[sku]===undefined?d.available[sku]:v.available[sku]===true;
 const date=s=>!s||/^20\d\d-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(s);
 if(!date(v.resumeDate||'')||!date(v.nextMarket||''))throw new Error('Date invalide');
 if(typeof v.holidayMessage!=='string'||v.holidayMessage.length>400)throw new Error('Message trop long');
 if(typeof (v.marketExceptions||'')!=='string'||(v.marketExceptions||'').length>350)throw new Error('Exceptions trop longues');
 const maxPots=Number.MAX_SAFE_INTEGER; // Compatibility with older storefronts
 return {shopPaused:v.shopPaused===true,holiday:v.holiday===true,holidayMessage:v.holidayMessage.trim(),resumeDate:v.resumeDate||'',nextMarket:v.nextMarket||'',marketExceptions:(v.marketExceptions||'').trim(),prices,available,shippingRatesApproved:v.shippingRatesApproved===true,maxPots,revision:Number(v.revision)||1};
}
function fail(code,message){const e=new Error(message);e.code=code;throw e;}
export function calculate(cart,fulfillment,s=defaults()){
 if(!['delivery','pickup','handoff'].includes(fulfillment))fail('DELIVERY','Mode de réception invalide');
 if(!cart||typeof cart!=='object'||Array.isArray(cart))fail('CART','Panier invalide');
 if(s.holiday||s.shopPaused)fail('PAUSED','Boutique fermée temporairement');
 const entries=Object.entries(cart);if(!entries.length||entries.length>SKUS.length)fail('CART','Panier vide ou invalide');
 let subtotal=0,n500=0,n1000,nPate=0,count=0; n1000=0;
 for(const [sku,qty] of entries){
  if(!SKUS.includes(sku)||!Number.isSafeInteger(qty)||qty<1)fail('QUANTITY','Produit ou quantité invalide');
  if(s.available[sku]!==true)fail('UNAVAILABLE','Produit momentanément indisponible : '+sku);
  subtotal+=qty*s.prices[sku];count+=qty;
  if(sku.endsWith(':500'))n500+=qty;else if(sku.endsWith(':1000'))n1000+=qty;else nPate+=qty;
 }
 if(!Number.isSafeInteger(subtotal)||!Number.isSafeInteger(count))fail('QUANTITY','Montant hors précision');
 if(n1000===1)fail('MIN_1KG','Pour le format 1 kg, commande minimum de deux pots');
 const discount500=Math.round(Math.floor(n500/12)*12*s.prices['printemps:500']*0.05);
 const discount1000=Math.round(Math.floor(n1000/6)*6*s.prices['printemps:1000']*0.05);
 const discount=discount500+discount1000;
 const shipping=fulfillment==='delivery'?deliveryCost(n500,n1000,nPate):{cents:0,needsQuote:false,boxes:0,detail:'Retrait gratuit'};
 if(shipping.cents!==null&&!Number.isSafeInteger(subtotal+shipping.cents))fail('QUANTITY','Montant hors précision');
 const marketDate=fulfillment==='pickup'?upcomingMarketDate(s.nextMarket):null;
 return {marketDate,subtotalCents:subtotal,discountCents:discount,productsCents:subtotal-discount,shippingCents:shipping.cents,totalCents:shipping.cents===null?null:subtotal-discount+shipping.cents,n500,n1000,nPate,count,needsQuote:shipping.needsQuote,shippingDetail:shipping.detail,shippingBoxes:shipping.boxes};
}
function upcomingMarketDate(value){
 if(typeof value!=='string'||!/^20\d\d-\d\d-\d\d$/.test(value))return null;
 const parsed=new Date(value+'T12:00:00Z');
 if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)return null;
 const parts=Object.fromEntries(new Intl.DateTimeFormat('fr-FR',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));
 return value>=parts.year+'-'+parts.month+'-'+parts.day?value:null;
}
function colissimo(kg){const rates=[{w:2,c:1119},{w:5,c:1739},{w:10,c:2529}];return rates.find(x=>kg<=x.w)?.c??null;}
export function deliveryCost(n500,n1000,nPate){
 if(n1000===3&&n500===0&&nPate===0)return {cents:1700,boxes:1,needsQuote:false,detail:'Forfait commercial de 17 € validé, poids réel à vérifier ultérieurement'};
 if((n1000>0&&n500>0)||nPate>0)return {cents:null,boxes:0,needsQuote:true,detail:'Emballage mixte ou pâte miel-cacahuète : frais de port à confirmer personnellement'};
 // Price full boxes in constant time, then price the remainder.
 let big=n1000%6,small=n500%12,boxes=Math.floor(n1000/6)+Math.floor(n500/12);
 let cents=boxes*colissimo(9.4);
 while(big>0){const n=Math.min(big,6);big-=n;boxes++;const x=colissimo(n*1.40+(n<=2?0.35:0.70));if(x===null)return {cents:null,boxes,needsQuote:true,detail:'Poids estimé supérieur au plafond de l’emballage'};cents+=x;}
 while(small>0){const n=Math.min(small,12);small-=n;boxes++;const x=colissimo(n*0.725+(n<=2?0.35:n<=6?0.55:0.75));if(x===null)return {cents:null,boxes,needsQuote:true,detail:'Poids estimé supérieur au plafond de l’emballage'};cents+=x;}
 return {cents,boxes,needsQuote:false,detail:'Tarif commercial indicatif fondé sur les tranches Colissimo 2026 ; à valider par le vendeur avant ouverture du paiement'};
}
export function validateCustomer(x,fulfillment){
 if(!x||typeof x!=='object'||Array.isArray(x))fail('CUSTOMER','Coordonnées invalides');
 const clean=(k,max=150)=>{if(typeof x[k]!=='string'||x[k].length>max)fail('CUSTOMER','Champ invalide : '+k);return x[k].trim();};
 const name=clean('name',120),email=clean('email',200),phone=clean('phone',40),address=clean('address',300),postcode=clean('postcode',12),city=clean('city',110),note=clean('note',600);
 if(name.length<2||!/^\S+@\S+\.\S+$/.test(email))fail('CUSTOMER','Nom ou e-mail invalide');
 if(fulfillment==='delivery'&&(!address||!postcode||!city))fail('CUSTOMER','Adresse de livraison requise');
 return {name,email,phone,address,postcode,city,note};
}
export function paymentMethodValid(payment,fulfillment){return ['bank','card'].includes(payment)||(payment==='cash'&&fulfillment!=='delivery');}
export function allowedCard(quote,settings){return !quote.needsQuote&&(settings.shippingRatesApproved||quote.shippingCents===0||(quote.n1000===3&&quote.n500===0&&quote.nPate===0));}
export function publicCatalog(settings,ordersEnabled=false){return {prices:settings.prices,available:settings.available,holiday:settings.holiday,holidayMessage:settings.holidayMessage,resumeDate:settings.resumeDate,nextMarket:settings.nextMarket,marketExceptions:settings.marketExceptions,shopPaused:settings.shopPaused,ordersEnabled,shippingRatesApproved:settings.shippingRatesApproved,maxPots:Number.MAX_SAFE_INTEGER};}

