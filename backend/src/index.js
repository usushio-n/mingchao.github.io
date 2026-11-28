const J = { "content-type": "application/json; charset=utf-8" };
const reply = (body, status=200) => new Response(JSON.stringify(body), { status, headers: J });
const bytes = n => { const a=new Uint8Array(n); crypto.getRandomValues(a); return a; };
const b64 = a => btoa(String.fromCharCode(...new Uint8Array(a)));
const unb64 = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const norm = s => String(s||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
async function hash(s) { const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,"0")).join(""); }
async function key(env) { if(!env.CARD_ENCRYPTION_KEY || env.CARD_ENCRYPTION_KEY.length < 32) throw new Error("CARD_ENCRYPTION_KEY must be at least 32 characters"); const raw=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(env.CARD_ENCRYPTION_KEY)); return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]); }
async function encrypt(s,env) { const iv=bytes(12), k=await key(env), c=await crypto.subtle.encrypt({name:"AES-GCM",iv},k,new TextEncoder().encode(s)); return b64(iv)+"."+b64(c); }
async function decrypt(s,env) { const [iv,c]=s.split("."); const p=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv)},await key(env),unb64(c)); return new TextDecoder().decode(p); }
function makeCode() { const alphabet="23456789ABCDEFGHJKLMNPQRSTUVWXYZ", r=bytes(16); let s=""; for(const x of r)s+=alphabet[x%alphabet.length]; return "MC26-"+s.slice(0,4)+"-"+s.slice(4,8)+"-"+s.slice(8,12)+"-"+s.slice(12); }
function eq(a,b) { if(!a||!b||a.length!==b.length)return false; let d=0; for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i); return d===0; }
async function auth(req,env,name) { return eq((req.headers.get("authorization")||"").replace(/^Bearer\\s+/i,""),env[name]||""); }
function cors(env) { return { "access-control-allow-origin":env.ALLOWED_ORIGIN||"https://usushio-n.github.io","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"content-type,authorization","vary":"Origin" }; }
function out(res,env) { const h=new Headers(res.headers); for(const [k,v] of Object.entries(cors(env)))h.set(k,v); return new Response(res.body,{status:res.status,headers:h}); }
const validJwk = j => j&&j.kty==="EC"&&j.crv==="P-256"&&typeof j.x==="string"&&typeof j.y==="string"&&!j.d;
const canon = j => JSON.stringify({kty:j.kty,crv:j.crv,x:j.x,y:j.y});
async function log(db,actor,action,target="",detail="") { await db.prepare("INSERT INTO audit_logs(actor,action,target,detail) VALUES(?,?,?,?)").bind(actor,action,target,detail).run(); }

async function admin(req,env,url) {
  if(!await auth(req,env,"ADMIN_TOKEN"))return reply({error:"unauthorized"},401);
  if(req.method==="POST"&&url.pathname==="/api/admin/generate") {
    const n=Number((await req.json().catch(()=>({}))).count);
    if(!Number.isInteger(n)||n<1||n>1000)return reply({error:"count must be 1..1000"},400);
    const cards=[];
    for(let i=0;i<n;i++){const code=makeCode(), h=await hash(norm(code)), c=await encrypt(code,env); await env.DB.prepare("INSERT INTO cards(code_hash,code_ciphertext) VALUES(?,?)").bind(h,c).run(); cards.push({code,status:"available"});}
    await log(env.DB,"admin","generate",String(n));
    return reply({generated:n,cards});
  }
  if(req.method==="GET"&&url.pathname==="/api/admin/stats") {
    const cards=await env.DB.prepare("SELECT status,COUNT(*) count FROM cards GROUP BY status").all();
    const orders=await env.DB.prepare("SELECT status,COUNT(*) count FROM orders GROUP BY status").all();
    return reply({cards:cards.results||[],orders:orders.results||[]});
  }
  if(req.method==="GET"&&url.pathname==="/api/admin/orders") {
    const r=await env.DB.prepare("SELECT o.external_order_id,o.channel,o.status,o.created_at,o.fulfilled_at,c.id card_id,c.status card_status,c.activated_at FROM orders o LEFT JOIN cards c ON c.id=o.card_id ORDER BY o.id DESC LIMIT 100").all();
    return reply({orders:r.results||[]});
  }
  const reset=url.pathname.match(/^\/api\/admin\/cards\/(\d+)\/reset-device$/);
  if(req.method==="POST"&&reset){const r=await env.DB.prepare("UPDATE cards SET status='issued',device_key_hash=NULL,device_public_jwk=NULL,activated_at=NULL WHERE id=? AND status='activated'").bind(Number(reset[1])).run(); if(!r.meta.changes)return reply({error:"not_found_or_not_activated"},404); await log(env.DB,"admin","reset_device",reset[1]); return reply({ok:true});}
  const disable=url.pathname.match(/^\/api\/admin\/cards\/(\d+)\/disable$/);
  if(req.method==="POST"&&disable){const r=await env.DB.prepare("UPDATE cards SET status='disabled',disabled_at=datetime('now') WHERE id=? AND status IN ('available','issued','activated')").bind(Number(disable[1])).run(); if(!r.meta.changes)return reply({error:"not_found_or_disabled"},404); await log(env.DB,"admin","disable",disable[1]); return reply({ok:true});}
  return reply({error:"not_found"},404);
}

async function paid(req,env) {
  if(!await auth(req,env,"ORDER_WEBHOOK_SECRET"))return reply({error:"unauthorized"},401);
  const b=await req.json().catch(()=>({})), oid=String(b.orderId||"").trim(), channel=String(b.channel||"xhs").slice(0,32);
  if(!oid||oid.length>128)return reply({error:"valid_orderId_required"},400);
  await env.DB.prepare("INSERT OR IGNORE INTO orders(channel,external_order_id,status) VALUES(?,?,'paid')").bind(channel,oid).run();
  let card=await env.DB.prepare("SELECT id,code_ciphertext FROM cards WHERE order_id=?").bind(oid).first();
  if(!card)card=await env.DB.prepare(`UPDATE cards SET status='issued',order_id=?,issued_at=datetime('now')
    WHERE id=(SELECT id FROM cards WHERE status='available' AND order_id IS NULL ORDER BY id LIMIT 1)
    AND NOT EXISTS(SELECT 1 FROM cards WHERE order_id=?)
    RETURNING id,code_ciphertext`).bind(oid,oid).first();
  if(!card)return reply({error:"out_of_stock"},409);
  await env.DB.prepare("UPDATE orders SET card_id=?,status='fulfilled',fulfilled_at=datetime('now') WHERE external_order_id=?").bind(card.id,oid).run();
  await log(env.DB,"channel","auto_issue",oid,"card_id="+card.id);
  return reply({ok:true,orderId:oid,cardId:card.id,code:await decrypt(card.code_ciphertext,env)});
}

async function redeem(req,env) {
  const b=await req.json().catch(()=>({})), code=String(b.code||""), jwk=b.publicKeyJwk;
  if(!code||!validJwk(jwk))return reply({error:"invalid_request"},400);
  const h=await hash(norm(code)), kh=await hash(canon(jwk));
  const card=await env.DB.prepare("SELECT id,status,device_key_hash FROM cards WHERE code_hash=?").bind(h).first();
  if(!card)return reply({error:"invalid_code"},404);
  if(card.status==="disabled")return reply({error:"disabled"},403);
  if(card.status==="activated")return card.device_key_hash===kh?reply({ok:true,alreadyBound:true}):reply({error:"bound_to_another_device"},409);
  if(card.status!=="issued")return reply({error:"not_issued"},409);
  const r=await env.DB.prepare("UPDATE cards SET status='activated',device_key_hash=?,device_public_jwk=?,activated_at=datetime('now') WHERE id=? AND status='issued' AND device_key_hash IS NULL").bind(kh,canon(jwk),card.id).run();
  if(!r.meta.changes){const latest=await env.DB.prepare("SELECT status,device_key_hash FROM cards WHERE id=?").bind(card.id).first(); if(latest?.status==="activated"&&latest.device_key_hash===kh)return reply({ok:true,alreadyBound:true}); return reply({error:"bound_to_another_device"},409);}
  await log(env.DB,"customer","activate",String(card.id)); return reply({ok:true,alreadyBound:false});
}
async function challenge(req,env) {
  const b=await req.json().catch(()=>({})), jwk=b.publicKeyJwk;
  if(!validJwk(jwk))return reply({error:"invalid_public_key"},400);
  const kh=await hash(canon(jwk)), card=await env.DB.prepare("SELECT id FROM cards WHERE status='activated' AND device_key_hash=?").bind(kh).first();
  if(!card)return reply({error:"device_not_activated"},403);
  const id=b64(bytes(18)).replace(/[+/=]/g,""), nonce=b64(bytes(32)), exp=Math.floor(Date.now()/1000)+300;
  await env.DB.prepare("INSERT INTO device_challenges(id,card_id,nonce,expires_at) VALUES(?,?,?,?)").bind(id,card.id,nonce,exp).run();
  return reply({challengeId:id,nonce});
}
async function verify(req,env) {
  const b=await req.json().catch(()=>({})), id=String(b.challengeId||""), sig=String(b.signature||"");
  const row=await env.DB.prepare("SELECT ch.id,ch.nonce,ch.expires_at,c.device_public_jwk FROM device_challenges ch JOIN cards c ON c.id=ch.card_id WHERE ch.id=? AND c.status='activated'").bind(id).first();
  if(!row||row.expires_at<Math.floor(Date.now()/1000))return reply({error:"challenge_expired"},403);
  try {
    const pub=await crypto.subtle.importKey("jwk",JSON.parse(row.device_public_jwk),{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
    const ok=await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},pub,unb64(sig),new TextEncoder().encode(row.nonce));
    await env.DB.prepare("DELETE FROM device_challenges WHERE id=?").bind(id).run();
    return ok?reply({ok:true,access:"granted"}):reply({error:"invalid_signature"},403);
  } catch { return reply({error:"verification_failed"},400); }
}
export default { async fetch(req,env) {
  const u=new URL(req.url);
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors(env)});
  let r;
  try {
    if(u.pathname==="/health")r=reply({ok:true,service:"mingchao-license-server"});
    else if(u.pathname.startsWith("/api/admin/"))r=await admin(req,env,u);
    else if(u.pathname==="/api/channel/orders/paid"&&req.method==="POST")r=await paid(req,env);
    else if(u.pathname==="/api/redeem"&&req.method==="POST")r=await redeem(req,env);
    else if(u.pathname==="/api/device/challenge"&&req.method==="POST")r=await challenge(req,env);
    else if(u.pathname==="/api/device/verify"&&req.method==="POST")r=await verify(req,env);
    else r=reply({error:"not_found"},404);
  } catch(e) { console.error(e); r=reply({error:"internal_error"},500); }
  return out(r,env);
}};
