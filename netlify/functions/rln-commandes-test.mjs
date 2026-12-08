import { withLambda } from '@netlify/aws-lambda-compat';
import { getUser } from '@netlify/identity';

// Temporary diagnostic: no orders, no storage writes, no payment API calls.
const preview = 'https://deploy-preview-2--rucher-louve-noire-site.netlify.app';
const identity = 'https://rucher-louve-noire-site.netlify.app/.netlify/identity/user';
const headers = {'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'};
const json = (statusCode, data) => ({statusCode,headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(data)});
const safeTest = () => process.env.RLN_ENVIRONMENT === 'test' && process.env.SUMUP_AUTO_PAYMENTS === 'false';

async function authorized(event) {
  const expected = (process.env.RLN_ADMIN_EMAIL || '').trim().toLowerCase();
  if (!expected) return false;
  const matches = (email, roles) => typeof email === 'string' && email.trim().toLowerCase() === expected && Array.isArray(roles) && roles.includes('admin');
  try { const user = await getUser(); if (user && matches(user.email,user.roles)) return true; } catch {}
  const bearer = event.headers?.authorization || event.headers?.Authorization || '';
  if (!/^Bearer [A-Za-z0-9._~+/-]+={0,2}$/.test(bearer)) return false;
  const res = await fetch(identity,{headers:{Authorization:bearer},redirect:'error',signal:AbortSignal.timeout(7000)});
  if (!res.ok) return false;
  const user = await res.json();
  return matches(user.email,user.app_metadata?.roles);
}

const page = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Simulation de commandes RLN</title><script src="https://identity.netlify.com/v1/netlify-identity-widget.js"></script><style>body{margin:0;background:#f6f3eb;color:#28362c;font:16px/1.6 system-ui}main{max-width:640px;margin:6vh auto;padding:24px}button{background:#28362c;color:white;border:0;border-radius:5px;padding:12px 18px;font:inherit;margin:8px 0;display:block}button:disabled{opacity:.5}#result{overflow-wrap:anywhere;white-space:pre-wrap}</style></head><body><main><small>SIMULATION — AUCUN PAIEMENT RÉEL</small><h1>Test des commandes</h1><p>Un pot de miel de printemps 500 g, retrait gratuit, coordonnées fictives. Aucun virement à effectuer, aucun paiement en espèces.</p><button id="login">Me connecter</button><button id="bank" disabled>Simuler une demande par virement</button><button id="cash" disabled>Simuler une demande en espèces</button><p id="result" role="status">Connexion administrateur requise.</p><p><a href="/admin.html">Retour à l'administration de test</a></p></main><script>
(()=>{const $=id=>document.getElementById(id);const result=$('result'),bank=$('bank'),cash=$('cash'),login=$('login'),widget=window.netlifyIdentity;if(!widget){result.textContent='Module de connexion indisponible.';return;}function refresh(){const connected=!!widget.currentUser();bank.disabled=cash.disabled=!connected;login.hidden=connected;}widget.on('init',refresh);widget.on('login',()=>{widget.close();refresh()});widget.on('logout',refresh);login.onclick=()=>widget.open('login');refresh();async function send(payment){bank.disabled=cash.disabled=true;result.textContent='Envoi en cours…';try{const token=await widget.refresh();if(!token)throw Error('Connexion requise');const response=await fetch(location.pathname,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({payment})});const data=await response.json();if(!response.ok)throw Error(data.error||'Échec HTTP');result.textContent='Simulation enregistrée. Référence : '+data.reference+' | Statut : '+data.status+' | Total simulé : '+(data.totalCents/100).toFixed(2)+' EUR. Vérifier la notification dans Gmail.';}catch(err){result.textContent='Erreur : '+err.message;}finally{refresh();}}bank.onclick=()=>send('bank');cash.onclick=()=>send('cash');})();
</script></body></html>`;

export default withLambda(async (event) => {
  if (!safeTest()) return json(409,{error:'Test bloqué hors environnement de prévisualisation sécurisé.'});
  if(event.httpMethod==='GET')return {statusCode:200,headers:{...headers,'Content-Type':'text/html; charset=utf-8'},body:page};
  if(event.httpMethod!=='POST')return json(405,{error:'Méthode refusée'});
  try {
    if(!await authorized(event))return json(403,{error:'Accès réservé à l’administrateur'});
    const payment=JSON.parse(event.body||'{}').payment;
    if(!['bank','cash'].includes(payment))return json(400,{error:'Mode de paiement de test invalide'});
    const fixture={payment,fulfillment:'pickup',cart:{'printemps:500':1},customer:{name:'Client fictif TEST RLN',email:'test@example.invalid',phone:'',address:'',postcode:'',city:'',note:''}};
    const response=await fetch(preview+'/.netlify/functions/rln-order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fixture),redirect:'error',signal:AbortSignal.timeout(25000)});
    const data=await response.json();
    if(!response.ok)return json(response.status,{error:data.error||'Commande de test refusée'});
    return json(200,{reference:data.reference,status:data.status,totalCents:data.quote.totalCents});
  }catch(err){console.error('Simulation RLN',err.message);return json(502,{error:'Échec de la simulation. Vérifier les journaux avant de relancer.'});}
});
