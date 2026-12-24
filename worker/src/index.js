/**
 * OrStore Bénin — API Cloudflare Workers (D1 + R2 + Auth JWT/PBKDF2)
 */

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.CORS_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

function json(data, status = 200, env = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...corsHeaders(env) },
  });
}

function uid(prefix = '') {
  return prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

// ── CRYPTO : PBKDF2 + JWT HMAC-SHA256 ──
function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64url(bytes) {
  let str = '';
  const arr = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
  for (const b of arr) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hashPassword(password, saltHex) {
  const salt = saltHex
    ? Uint8Array.from(saltHex.match(/.{2}/g).map((h) => parseInt(h, 16)))
    : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return { hash: toHex(bits), salt: toHex(salt) };
}

async function signJwt(payload, secret) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7 }));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

async function verifyJwt(token, secret) {
  try {
    const [h, b, s] = token.split('.');
    if (!h || !b || !s) return null;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('HMAC', key, fromB64url(s), new TextEncoder().encode(`${h}.${b}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(b)));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function getAuthUser(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const secret = env.JWT_SECRET || 'dev-secret-change-me';
  const payload = await verifyJwt(auth.slice(7), secret);
  if (!payload) return null;
  const user = await env.DB.prepare('SELECT id, name, email, phone, role FROM users WHERE id = ?').bind(payload.sub).first();
  return user || null;
}

async function ensureBootstrapAdmin(env) {
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) return;
  const email = env.ADMIN_EMAIL.trim().toLowerCase();
  const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (!exists) {
    const { hash, salt } = await hashPassword(env.ADMIN_PASSWORD);
    await env.DB.prepare(
      'INSERT INTO users (id, name, email, phone, password_hash, password_salt, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(uid('usr_'), 'Administrateur OrStore', email, '', hash, salt, 'admin', Date.now()).run();
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      // ── HEALTH ──
      if (path === '/api/health') {
        return json({ ok: true, service: 'orstore-benin-api', time: Date.now() }, 200, env);
      }

      // ── SERVIR LES IMAGES R2 ──
      if (method === 'GET' && path.startsWith('/media/')) {
        const key = decodeURIComponent(path.slice(7));
        const obj = await env.MEDIA.get(key);
        if (!obj) return new Response('Not found', { status: 404, headers: corsHeaders(env) });
        const headers = new Headers(corsHeaders(env));
        obj.writeHttpMetadata(headers);
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        return new Response(obj.body, { headers });
      }

      // ── AUTH ──
      if (method === 'POST' && path === '/api/auth/register') {
        const body = await request.json();
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const phone = String(body.phone || '').trim();
        const password = String(body.password || '');
        if (!name || !email || password.length < 6) {
          return json({ error: 'Nom, email et mot de passe (min. 6 caractères) requis.' }, 400, env);
        }
        const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
        if (exists) return json({ error: 'Cet email est déjà utilisé.' }, 409, env);

        const { hash, salt } = await hashPassword(password);
        const id = uid('usr_');
        // Rôle toujours 'customer' à l'inscription publique (sécurité stricte)
        await env.DB.prepare(
          'INSERT INTO users (id, name, email, phone, password_hash, password_salt, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(id, name, email, phone, hash, salt, 'customer', Date.now()).run();

        const user = { id, name, email, phone, role: 'customer' };
        const token = await signJwt({ sub: id, role: 'customer' }, env.JWT_SECRET || 'dev-secret-change-me');
        return json({ token, user }, 201, env);
      }

      if (method === 'POST' && path === '/api/auth/login') {
        await ensureBootstrapAdmin(env);
        const body = await request.json();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
        if (!row) return json({ error: 'Email ou mot de passe incorrect.' }, 401, env);
        const { hash } = await hashPassword(password, row.password_salt);
        if (hash !== row.password_hash) return json({ error: 'Email ou mot de passe incorrect.' }, 401, env);

        const user = { id: row.id, name: row.name, email: row.email, phone: row.phone, role: row.role };
        const token = await signJwt({ sub: row.id, role: row.role }, env.JWT_SECRET || 'dev-secret-change-me');
        return json({ token, user }, 200, env);
      }

      if (method === 'GET' && path === '/api/auth/me') {
        const user = await getAuthUser(request, env);
        if (!user) return json({ error: 'Non authentifié.' }, 401, env);
        return json({ user }, 200, env);
      }

      // ── SETTINGS (public GET, admin PUT) ──
      if (method === 'GET' && path === '/api/settings') {
        const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
        const obj = {};
        for (const r of results) obj[r.key] = r.value;
        return json({ settings: obj }, 200, env);
      }

      if (method === 'PUT' && path === '/api/settings') {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const body = await request.json();
        const allowed = ['wa_number', 'phone_display', 'email', 'address', 'facebook', 'telegram', 'instagram'];
        for (const k of allowed) {
          if (k in body) {
            await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
              .bind(k, String(body[k] ?? '').trim()).run();
          }
        }
        return json({ ok: true }, 200, env);
      }

      // ── PRODUITS ──
      if (method === 'GET' && path === '/api/products') {
        const user = await getAuthUser(request, env);
        const includeAll = user?.role === 'admin' && url.searchParams.get('all') === '1';
        const sql = includeAll
          ? 'SELECT * FROM products ORDER BY created_at DESC'
          : 'SELECT * FROM products WHERE active = 1 ORDER BY created_at DESC';
        const { results } = await env.DB.prepare(sql).all();
        return json({ products: results.map(mapProduct) }, 200, env);
      }

      if (method === 'POST' && path === '/api/products') {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const b = await request.json();
        if (!b.name || !b.cat || b.price == null || !b.desc) {
          return json({ error: 'Champs obligatoires manquants.' }, 400, env);
        }
        const now = Date.now();
        const id = uid('prd_');
        const photosJson = JSON.stringify(Array.isArray(b.photos) ? b.photos : (b.photo ? [b.photo] : []));
        await env.DB.prepare(
          `INSERT INTO products (id, name, description, price, orig_price, category, emoji, photo_url, photos_json, photo_key, location, stock, is_new, featured, active, seller_name, seller_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id, String(b.name).trim(), String(b.desc).trim(), Math.max(0, Number(b.price) || 0),
          b.orig ? Number(b.orig) : null, String(b.cat).trim(), String(b.emoji || '📦'),
          b.photo || null, photosJson, b.photoKey || null, String(b.loc || 'Cotonou').trim(),
          Math.max(0, Number(b.stock ?? 10)), b.isNew ? 1 : 0, b.featured ? 1 : 0,
          b.active === false ? 0 : 1, String(b.sellerName || 'OrStore'), user.id, now, now
        ).run();
        const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
        return json({ product: mapProduct(row) }, 201, env);
      }

      if (method === 'PUT' && path.startsWith('/api/products/')) {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const id = path.split('/')[3];
        const b = await request.json();
        const photosJson = JSON.stringify(Array.isArray(b.photos) ? b.photos : (b.photo ? [b.photo] : []));
        await env.DB.prepare(
          `UPDATE products SET name=?, description=?, price=?, orig_price=?, category=?, emoji=?, photo_url=?, photos_json=?, photo_key=?, location=?, stock=?, is_new=?, featured=?, active=?, updated_at=? WHERE id=?`
        ).bind(
          String(b.name).trim(), String(b.desc).trim(), Math.max(0, Number(b.price) || 0),
          b.orig ? Number(b.orig) : null, String(b.cat).trim(), String(b.emoji || '📦'),
          b.photo || null, photosJson, b.photoKey || null, String(b.loc || 'Cotonou').trim(),
          Math.max(0, Number(b.stock ?? 10)), b.isNew ? 1 : 0, b.featured ? 1 : 0,
          b.active === false ? 0 : 1, Date.now(), id
        ).run();
        const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
        return json({ product: row ? mapProduct(row) : null }, 200, env);
      }

      if (method === 'DELETE' && path.startsWith('/api/products/')) {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const id = path.split('/')[3];
        const row = await env.DB.prepare('SELECT photo_key FROM products WHERE id = ?').bind(id).first();
        if (row?.photo_key && env.MEDIA) {
          await env.MEDIA.delete(row.photo_key).catch(() => {});
        }
        await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
        return json({ ok: true }, 200, env);
      }

      // ── UPLOAD IMAGE R2 (admin) ──
      if (method === 'POST' && path === '/api/upload') {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const form = await request.formData();
        const file = form.get('file');
        if (!file || typeof file === 'string') return json({ error: 'Fichier manquant.' }, 400, env);
        const ext = (file.name || 'img.jpg').split('.').pop().replace(/[^a-z0-9]/gi, '').slice(0, 6) || 'jpg';
        const key = `products/${Date.now()}_${uid('')}.${ext}`;
        await env.MEDIA.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: file.type || 'image/jpeg' },
        });
        const photoUrl = `${url.origin}/media/${encodeURIComponent(key)}`;
        return json({ url: photoUrl, key }, 201, env);
      }

      // ── COMMANDES ──
      if (method === 'POST' && path === '/api/orders') {
        const user = await getAuthUser(request, env);
        const b = await request.json();
        const items = Array.isArray(b.items) ? b.items : [];
        if (!items.length) return json({ error: 'Panier vide.' }, 400, env);
        const total = items.reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 1), 0);
        const now = Date.now();
        const id = uid('ord_');
        await env.DB.prepare(
          `INSERT INTO orders (id, user_id, customer_name, customer_phone, customer_email, channel, items_json, total, note, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        ).bind(
          id, user?.id || null, String(b.customerName || user?.name || 'Client').trim(),
          String(b.customerPhone || user?.phone || '').trim(), String(b.customerEmail || user?.email || '').trim(),
          b.channel === 'whatsapp' ? 'whatsapp' : 'site', JSON.stringify(items), total,
          String(b.note || '').trim(), now, now
        ).run();
        return json({ id, total, status: 'pending' }, 201, env);
      }

      if (method === 'GET' && path === '/api/orders') {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const { results } = await env.DB.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200').all();
        return json({
          orders: results.map((o) => ({
            id: o.id, customerName: o.customer_name, customerPhone: o.customer_phone,
            customerEmail: o.customer_email, channel: o.channel, items: JSON.parse(o.items_json || '[]'),
            total: o.total, note: o.note, status: o.status, createdAt: o.created_at,
          })),
        }, 200, env);
      }

      if (method === 'PATCH' && path.startsWith('/api/orders/')) {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const id = path.split('/')[3];
        const b = await request.json();
        const valid = ['pending', 'confirmed', 'shipping', 'delivered', 'cancelled'];
        if (!valid.includes(b.status)) return json({ error: 'Statut invalide.' }, 400, env);
        await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').bind(b.status, Date.now(), id).run();
        return json({ ok: true }, 200, env);
      }

      // ── MESSAGERIE ──
      if (method === 'GET' && path === '/api/conversations') {
        const user = await getAuthUser(request, env);
        if (!user || user.role !== 'admin') return json({ error: 'Accès administrateur requis.' }, 403, env);
        const { results } = await env.DB.prepare('SELECT * FROM conversations ORDER BY last_at DESC LIMIT 100').all();
        return json({ conversations: results }, 200, env);
      }

      if (method === 'GET' && path.startsWith('/api/conversations/') && path.endsWith('/messages')) {
        const convId = path.split('/')[3];
        const { results } = await env.DB.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC').bind(convId).all();
        const user = await getAuthUser(request, env);
        if (user?.role === 'admin') {
          await env.DB.prepare('UPDATE conversations SET unread_admin = 0 WHERE id = ?').bind(convId).run();
        }
        return json({
          messages: results.map((m) => ({
            id: m.id, sender: m.sender_name, isAdmin: !!m.is_admin,
            text: m.text, ctx: m.ctx_json ? JSON.parse(m.ctx_json) : null, createdAt: m.created_at,
          })),
        }, 200, env);
      }

      if (method === 'POST' && path.startsWith('/api/conversations/') && path.endsWith('/messages')) {
        const convId = path.split('/')[3];
        const user = await getAuthUser(request, env);
        const b = await request.json();
        const text = String(b.text || '').trim();
        if (!text) return json({ error: 'Message vide.' }, 400, env);
        const isAdm = user?.role === 'admin' ? 1 : 0;
        const sender = String(b.senderName || user?.name || 'Client').trim();
        const now = Date.now();
        const msgId = uid('msg_');

        await env.DB.prepare(
          `INSERT INTO conversations (id, user_id, customer_name, customer_email, last_message, last_at, unread_admin, unread_customer)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET last_message = excluded.last_message, last_at = excluded.last_at,
           unread_admin = CASE WHEN ? = 0 THEN conversations.unread_admin + 1 ELSE 0 END,
           unread_customer = CASE WHEN ? = 1 THEN conversations.unread_customer + 1 ELSE 0 END`
        ).bind(convId, user?.id || null, sender, user?.email || '', text.slice(0, 140), now, isAdm ? 0 : 1, isAdm ? 1 : 0, isAdm, isAdm).run();

        await env.DB.prepare(
          'INSERT INTO messages (id, conversation_id, sender_name, is_admin, text, ctx_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).bind(msgId, convId, sender, isAdm, text, b.ctx ? JSON.stringify(b.ctx) : null, now).run();

        return json({ id: msgId, createdAt: now }, 201, env);
      }

      // ── CONTACT ──
      if (method === 'POST' && path === '/api/contact') {
        const b = await request.json();
        if (!b.name || !b.email || !b.message) return json({ error: 'Champs requis.' }, 400, env);
        await env.DB.prepare(
          'INSERT INTO contact_messages (id, name, email, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(uid('cnt_'), String(b.name).trim(), String(b.email).trim(), String(b.subject || 'Autre'), String(b.message).trim(), Date.now()).run();
        return json({ ok: true }, 201, env);
      }

      return json({ error: 'Route introuvable.' }, 404, env);
    } catch (err) {
      return json({ error: err.message || 'Erreur serveur interne.' }, 500, env);
    }
  },
};

function mapProduct(r) {
  return {
    id: r.id,
    name: r.name,
    desc: r.description,
    price: r.price,
    orig: r.orig_price,
    cat: r.category,
    emoji: r.emoji || '📦',
    photo: r.photo_url || null,
    photos: JSON.parse(r.photos_json || '[]'),
    photoKey: r.photo_key || null,
    loc: r.location || 'Cotonou',
    stock: r.stock ?? 10,
    isNew: !!r.is_new,
    featured: !!r.featured,
    active: r.active !== 0,
    sellerName: r.seller_name || 'OrStore',
    sellerId: r.seller_id || 'admin',
    createdAt: r.created_at,
  };
}
