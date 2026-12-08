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

const page = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Test serveur — Rucher de la Louve Noire</title><script src="https://identity.netlify.com/v1/netlify-identity-widget.js"></script><style>body{margin:0;background:#f6f3eb;color:#28362c;font:16px/1.6 system-ui}main{max-width:640px;margin:6vh auto;padding:24px}section{background:#fffdf9;border:1px solid #ded6c9;border-radius:8px;padding:24px}h1{font:500 2rem Georgia,serif}button{background:#28362c;color:white;border:0;border-radius:5px;padding:12px 18px;font:inherit;margin:8px 0}button:disabled{opacity:.5}#result{overflow-wrap:anywhere}</style></head><body><main><section><small>TEST TECHNIQUE — AUCUNE COMMANDE</small><h1>Test des notifications depuis le serveur</h1><p>Ce test n'enregistre aucune commande et ne contacte pas SumUp. Il transmet uniquement un formulaire de diagnostic à Netlify.</p><button id="login" type="button">Me connecter</button><button id="send" type="button" disabled>Envoyer le test serveur</button><p id="result" role="status">Connexion administrateur requise.</p><p><a href="/admin.html">Retour à l'administration</a></p></section></main><script>
(()=>{const $=id=>document.getElementById(id);const result=$('result'),send=$('send'),login=$('login');const widget=window.netlifyIdentity;if(!widget){result.textContent='Module de connexion indisponible.';return;}function refresh(){const connected=!!widget.currentUser();send.disabled=!connected;login.hidden=connected;result.textContent=connected?'Connecté : vous pouvez lancer le test.':'Connexion administrateur requise.';}widget.on('init',refresh);widget.on('login',()=>{widget.close();refresh()});widget.on('logout',refresh);login.onclick=()=>widget.open('login');refresh();send.onclick=async()=>{send.disabled=true;result.textContent='Transmission en cours…';try{const token=await widget.refresh();if(!token)throw Error('Connexion requise');const response=await fetch(location.pathname,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:'{}'});const data=await response.json();if(!response.ok)throw Error(data.error||'Échec HTTP');result.textContent=data.message+' Référence : '+data.reference;}catch(err){result.textContent='Erreur : '+err.message;}finally{send.disabled=false;}};})();
</script></body></html>`;

export default withLambda(async (event) => {
  if (!safeTest()) return json(409,{error:'Test bloqué : RLN_ENVIRONMENT=test et SUMUP_AUTO_PAYMENTS=false sont requis.'});
  if (event.httpMethod === 'GET') return {statusCode:200,headers:{...headers,'Content-Type':'text/html; charset=utf-8'},body:page};
  if (event.httpMethod !== 'POST') return json(405,{error:'Méthode refusée'});
  try {
    if (!await authorized(event)) return json(403,{error:'Accès réservé à l’administrateur'});
    const reference = 'SERVEUR-' + new Date().toISOString();
    const body = new URLSearchParams({'form-name':'rln-notification-test','robot-field':'',name:reference,message:'TEST SERVEUR ADMIN — aucune commande, aucun paiement. Vérifier la réception dans Gmail.'});
    const target = preview + '/test-notification-recue.html';
    const response = await fetch(target,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body.toString(),redirect:'manual',signal:AbortSignal.timeout(10000)});
    let acceptable = response.ok;
    if ([302,303].includes(response.status)) {
      const location = response.headers.get('location');
      acceptable = !!location && new URL(location,target).origin === preview && new URL(location,target).pathname === '/test-notification-recue.html';
    }
    if (!acceptable) return json(502,{error:'Netlify Forms : réponse HTTP '+response.status});
    return json(200,{reference,message:'Transmission HTTP acceptée. Vérifiez la réception effective dans Gmail.'});
  } catch (error) {
    console.error('Test serveur notification:', error.message);
    return json(502,{error:'Test impossible : vérifier les journaux de la fonction Netlify.'});
  }
});
