#!/usr/bin/env node
/**
 * Локальний білдер блогу Ridna — без CI, запускається руками перед комітом.
 *
 *   node tools/blog.mjs new <slug>       створити чернетку статті (під noindex)
 *   node tools/blog.mjs publish <slug>   зняти noindex — стаття йде в індекс
 *   node tools/blog.mjs build            перегенерувати лістинг, RSS і sitemap
 *   node tools/blog.mjs indexnow <slug>  сповістити Bing після деплою (--all — сайт, --kb — база знань)
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BLOG = join(ROOT, 'blog');
const SITE = 'https://ridna.net';
const TEMPLATE = join(ROOT, 'tools', 'post-template.html');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const today = () => new Date().toISOString().slice(0, 10);
const human = (iso) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' });

/* ---------- читання статей ---------- */
function readPosts() {
  if (!existsSync(BLOG)) return [];
  const posts = [];
  for (const slug of readdirSync(BLOG)) {
    const file = join(BLOG, slug, 'index.html');
    if (!statSync(join(BLOG, slug)).isDirectory() || !existsSync(file)) continue;
    const html = readFileSync(file, 'utf8');

    const ld = html.match(/<script type="application\/ld\+json">\s*(\{[\s\S]*?"@type":\s*"BlogPosting"[\s\S]*?\})\s*<\/script>/);
    if (!ld) { console.warn(`  ! ${slug}: не знайдено BlogPosting JSON-LD — пропускаю`); continue; }

    let meta;
    try { meta = JSON.parse(ld[1]); }
    catch (e) { console.warn(`  ! ${slug}: зламаний JSON-LD (${e.message}) — пропускаю`); continue; }

    const draft = /<meta[^>]+name="robots"[^>]+noindex/i.test(html);
    posts.push({
      slug, draft, file, html,
      title: meta.headline,
      description: meta.description || '',
      date: (meta.datePublished || '').slice(0, 10),
      updated: (meta.dateModified || meta.datePublished || '').slice(0, 10),
      image: meta.image || `${SITE}/og-image.png`,
    });
  }
  return posts.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/* ---------- перевірка узгодженості мета-даних ---------- */
function check(posts) {
  let warnings = 0;
  const warn = (slug, msg) => { console.warn(`  ⚠ ${slug}: ${msg}`); warnings++; };
  for (const p of posts) {
    if (!p.title) warn(p.slug, 'порожній headline у JSON-LD');
    if (!p.date || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) warn(p.slug, `некоректна datePublished: "${p.date}"`);
    if (!p.description) warn(p.slug, 'порожній description');
    else if (p.description.length > 160) warn(p.slug, `description ${p.description.length} символів — Google обріже (ліміт ~160)`);

    const titleTag = p.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    if (p.title && !titleTag.includes(p.title)) warn(p.slug, '<title> розійшовся з headline у JSON-LD');

    const metaDesc = p.html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
    if (metaDesc !== esc(p.description) && metaDesc !== p.description)
      warn(p.slug, 'meta description розійшовся з description у JSON-LD');

    const canonical = p.html.match(/<link rel="canonical" href="([^"]*)"/)?.[1] ?? '';
    if (canonical !== `${SITE}/blog/${p.slug}/`) warn(p.slug, `canonical не збігається зі слагом: "${canonical}"`);

    if (/\{\{[A-Z_]+\}\}/.test(p.html)) warn(p.slug, 'у файлі лишились незаповнені плейсхолдери {{...}}');
    if (('blog-' + p.slug).length > 40)
      warn(p.slug, `мітка кампанії "blog-${p.slug}" довша за 40 символів — Apple її обріже`);
    if (!/<!-- RELATED:START -->/.test(p.html))
      warn(p.slug, 'немає маркерів RELATED — блок схожих статей не згенерується');
    const natives = (p.html.match(/class="native"/g) || []).length;
    if (natives === 0) warn(p.slug, 'немає нативного блоку в кінці статті');
    if (natives > 1) warn(p.slug, `нативних блоків ${natives} — імовірно лишилась болванка з шаблону`);
    if (/Підзаголовок під тему статті|Два-три речення, що продовжують/.test(p.html))
      warn(p.slug, 'у нативному блоці лишився текст-болванка з шаблону');
  }
  return warnings;
}

/* ---------- генерація ---------- */
/* обкладинка не обовʼязкова: якщо у теці статті лежить cover.<ext> — вона
   стає мініатюрою в лістингу; якщо ні — картка рендериться без неї */
function coverOf(slug) {
  for (const ext of ['webp', 'jpg', 'jpeg', 'png']) {
    if (existsSync(join(BLOG, slug, `cover.${ext}`))) return `/blog/${slug}/cover.${ext}`;
  }
  return null;
}

function renderListing(posts) {
  if (!posts.length) return '    <li class="empty">Перші статті зʼявляться найближчим часом.</li>';
  return posts.map((p) => {
    const cover = coverOf(p.slug);
    const thumb = cover
      ? `\n        <img class="post-thumb" src="${cover}" alt="" loading="lazy" width="336" height="176" />`
      : '';
    return `    <li>
      <a class="post-card" href="/blog/${p.slug}/">${thumb}
        <div class="post-body">
          <h2>${esc(p.title)}</h2>
          <p>${esc(p.description)}</p>
          <span class="post-meta"><time datetime="${p.date}">${human(p.date)}</time></span>
        </div>
      </a>
    </li>`;
  }).join('\n');
}

/* HTML і CSS кешуються окремо (GitHub Pages віддає max-age=600), тож нова
   розмітка може застати старі стилі. Версія в посиланні це виключає. */
function stampCss(posts) {
  const css = readFileSync(join(BLOG, 'blog.css'));
  const v = createHash('sha1').update(css).digest('hex').slice(0, 8);
  const files = [join(BLOG, 'index.html'), ...posts.map((p) => p.file)];
  for (const file of files) {
    const html = readFileSync(file, 'utf8');
    const out = html.replace(/href="\/blog\/blog\.css(\?v=[a-f0-9]+)?"/, `href="/blog/blog.css?v=${v}"`);
    if (out !== html) writeFileSync(file, out);
  }
  return v;
}

function renderRelated(post, all) {
  const others = all.filter((p) => p.slug !== post.slug).slice(0, 8);
  if (!others.length) return '';
  const cards = others.map((p) => `          <a class="rel" href="/blog/${p.slug}/">
            <span class="rel-t">${esc(p.title)}</span>
            <span class="rel-d">${human(p.date)}</span>
          </a>`).join('\n');
  const arrow = (dir, d) => `<button class="rel-nav ${dir}" type="button" aria-label="${dir === 'prev' ? 'Попередні' : 'Наступні'}" hidden><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg></button>`;
  return `      <section class="related">
        <h3>Схожі статті</h3>
        <div class="rel-wrap">
          ${arrow('prev', 'M15 5l-7 7 7 7')}
          <div class="rel-carousel">
${cards}
          </div>
          ${arrow('next', 'M9 5l7 7-7 7')}
        </div>
      </section>`;
}

function writeRelated(posts) {
  for (const p of posts) {
    const block = renderRelated(p, posts);
    const out = p.html.replace(
      /(<!-- RELATED:START -->)[\s\S]*?(<!-- RELATED:END -->)/,
      block ? `$1\n${block}\n$2` : '$1\n$2'
    );
    if (out !== p.html) { writeFileSync(p.file, out); p.html = out; }
  }
}

function writeListing(posts) {
  const file = join(BLOG, 'index.html');
  const html = readFileSync(file, 'utf8');
  const out = html.replace(
    /(<!-- POSTS:START -->)[\s\S]*?(<!-- POSTS:END -->)/,
    `$1\n${renderListing(posts)}\n$2`
  );
  writeFileSync(file, out);
}

function writeFeed(posts) {
  const items = posts.map((p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${SITE}/blog/${p.slug}/</link>
      <guid isPermaLink="true">${SITE}/blog/${p.slug}/</guid>
      <description>${esc(p.description)}</description>
      <pubDate>${new Date(p.date + 'T09:00:00Z').toUTCString()}</pubDate>
    </item>`).join('\n');

  writeFileSync(join(BLOG, 'feed.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Блог Ridna</title>
    <link>${SITE}/blog/</link>
    <description>Практичні розбори для власників Instagram-магазинів: замовлення, Direct, доставка, оплати.</description>
    <language>uk</language>
    <atom:link href="${SITE}/blog/feed.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`);
}

function writeSitemap(posts) {
  const file = join(ROOT, 'sitemap.xml');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  // зберігаємо всі не-блогові URL як є, блогові перегенеровуємо
  const kept = [...existing.matchAll(/<url>[\s\S]*?<\/url>/g)]
    .map((m) => m[0])
    .filter((block) => !/\/blog\//.test(block));

  const blogUrls = [
    `  <url>\n    <loc>${SITE}/blog/</loc>\n    <lastmod>${posts[0]?.updated || today()}</lastmod>\n  </url>`,
    ...posts.map((p) => `  <url>\n    <loc>${SITE}/blog/${p.slug}/</loc>\n    <lastmod>${p.updated || p.date}</lastmod>\n  </url>`),
  ];

  writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...kept.map((b) => b.split('\n').map((l) => (l.startsWith(' ') ? l : '  ' + l)).join('\n')), ...blogUrls].join('\n')}
</urlset>
`);
}

/* ---------- команди ---------- */
function cmdNew(slug) {
  if (!slug) throw new Error('вкажи слаг: node tools/blog.mjs new yak-vesty-oblik-zamovlen');
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('слаг — тільки малі латинські літери, цифри й дефіси');
  const dir = join(BLOG, slug);
  if (existsSync(dir)) throw new Error(`стаття /blog/${slug}/ вже існує`);

  const d = today();
  const html = readFileSync(TEMPLATE, 'utf8')
    .replaceAll('{{SLUG}}', slug)
    .replaceAll('{{DATE_HUMAN}}', human(d))
    .replaceAll('{{DATE}}', d)
    .replaceAll('{{UPDATED}}', d)
    .replaceAll('{{IMAGE}}', '/og-image.png')
    .replaceAll('{{TITLE}}', 'ЗАГОЛОВОК СТАТТІ')
    .replaceAll('{{DESCRIPTION}}', 'Опис статті для пошуку й соцмереж — до 160 символів.');

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), html);
  console.log(`✓ чернетку створено: blog/${slug}/index.html`);
  console.log('  Заповни заголовок, опис і текст — і в <head>, і в JSON-LD.');
  console.log(`  Далі: node tools/blog.mjs publish ${slug}`);
}

function cmdPublish(slug) {
  const file = join(BLOG, slug || '', 'index.html');
  if (!slug || !existsSync(file)) throw new Error(`не знайдено blog/${slug}/index.html`);
  const html = readFileSync(file, 'utf8');
  if (!/name="robots"[^>]+noindex/i.test(html)) { console.log(`· blog/${slug}/ вже опубліковано`); return; }
  writeFileSync(file, html.replace(/^[ \t]*<meta name="robots" content="noindex"[^\n]*\n/m, ''));
  console.log(`✓ noindex знято: /blog/${slug}/`);
  console.log('  Не забудь: node tools/blog.mjs build');
}

function cmdDate(slug, date) {
  const file = join(BLOG, slug || '', 'index.html');
  if (!slug || !existsSync(file)) throw new Error(`не знайдено blog/${slug}/index.html`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('дата у форматі РРРР-ММ-ДД');
  if (Number.isNaN(Date.parse(date + 'T12:00:00Z'))) throw new Error(`неіснуюча дата: ${date}`);

  let html = readFileSync(file, 'utf8');
  const before = (html.match(/"datePublished":\s*"([^"]+)"/) || [])[1];
  html = html
    .replace(/(<meta property="article:published_time" content=")[^"]*(")/, `$1${date}$2`)
    .replace(/(<meta property="article:modified_time" content=")[^"]*(")/, `$1${date}$2`)
    .replace(/("datePublished":\s*")[^"]*(")/, `$1${date}$2`)
    .replace(/("dateModified":\s*")[^"]*(")/, `$1${date}$2`)
    .replace(/<time datetime="[^"]*">[^<]*<\/time>/, `<time datetime="${date}">${human(date)}</time>`);
  writeFileSync(file, html);
  console.log(`✓ ${slug}: ${before || '—'} → ${date} (${human(date)})`);
}

function cmdBuild() {
  const all = readPosts();
  const warnings = check(all);
  const live = all.filter((p) => !p.draft);
  writeRelated(live);
  writeListing(live);
  const cssV = stampCss(all);
  writeFeed(live);
  writeSitemap(live);
  const drafts = all.length - live.length;
  console.log(`✓ зібрано: ${live.length} опублікованих${drafts ? `, ${drafts} чернеток (не в індексі)` : ''}`);
  console.log(`  оновлено: blog/index.html, blog/feed.xml, sitemap.xml (css v=${cssV})`);
  if (warnings) console.log(`  ⚠ попереджень: ${warnings}`);
}

// IndexNow — миттєве сповіщення Bing (а також Yandex, Seznam, Naver) про нові
// й оновлені сторінки. Google у протоколі не бере участі: для нього працює лише
// sitemap із lastmod.
//
// Ключ у кожного хоста свій: пошуковик звіряє його з файлом /<ключ>.txt у корені
// того самого хоста, а в одному запиті можуть бути адреси лише одного хоста.
// ridna.net — файл у корені цього репо. help.ridna.net — файл віддає воркер бази
// знань (~/Projects/ridna/infra/cloudflare-help); він же щогодини сам пінгує
// свіжі зміни в базі, тож --kb тут — щоб разово наздогнати все.
//
// ВАЖЛИВО: запускати ПІСЛЯ git push і деплою GitHub Pages — інакше пошуковик
// прийде на сторінку, якої ще немає або яка ще під noindex.
const INDEXNOW_KEYS = {
  'ridna.net': '4dda1387bd4d92ae921969573591fb65',
  'help.ridna.net': '569c1d9564fd5acfdc9e8095fef56a41',
};
const KB = 'https://help.ridna.net';

const sitemapLocs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

async function cmdIndexNow() {
  const args = process.argv.slice(3);
  const flags = args.filter((a) => a.startsWith('--'));
  const bad = flags.filter((f) => f !== '--all' && f !== '--kb');
  if (bad.length) throw new Error(`невідомий прапорець ${bad.join(', ')} (є --all і --kb)`);
  const items = args.filter((a) => !a.startsWith('--'));
  const urls = [];

  if (!args.length || flags.includes('--all')) {
    // беремо все з sitemap.xml — так у список потрапляють і не-блогові
    // сторінки (/integrations/ тощо), і нічого не треба дублювати руками
    const drafts = new Set(readPosts().filter((p) => p.draft).map((p) => `${SITE}/blog/${p.slug}/`));
    urls.push(...sitemapLocs(readFileSync(join(ROOT, 'sitemap.xml'), 'utf8')).filter((u) => !drafts.has(u)));
  }
  if (flags.includes('--kb')) {
    // живий sitemap бази знань: воркер будує його з бази, тож у ньому рівно
    // опубліковані статті й оновлення
    const r = await fetch(`${KB}/sitemap.xml`);
    if (!r.ok) throw new Error(`sitemap бази знань недоступний: HTTP ${r.status}`);
    urls.push(...sitemapLocs(await r.text()));
  }
  const slugs = items.filter((a) => !/^https?:\/\//.test(a));
  if (slugs.length) {
    const published = new Set(readPosts().filter((p) => !p.draft).map((p) => p.slug));
    for (const s of slugs)
      if (!published.has(s)) throw new Error(`немає опублікованої статті "${s}" (можливо, ще чернетка)`);
    urls.push(`${SITE}/blog/`, ...slugs.map((s) => `${SITE}/blog/${s}/`));
  }
  // повні адреси — наприклад, окремі статті бази знань
  urls.push(...items.filter((a) => /^https?:\/\//.test(a)));

  const byHost = new Map();
  for (const u of new Set(urls)) {
    const host = new URL(u).host;
    if (!INDEXNOW_KEYS[host]) throw new Error(`для ${host} немає ключа IndexNow: ${u}`);
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(u);
  }
  for (const [host, list] of byHost) await pingIndexNow(host, list);
}

async function pingIndexNow(host, urls) {
  const key = INDEXNOW_KEYS[host];
  const keyUrl = `https://${host}/${key}.txt`;
  const probe = await fetch(keyUrl);
  const body = probe.ok ? (await probe.text()).trim() : '';
  if (body !== key)
    throw new Error(`файл ключа недоступний або не збігається: ${keyUrl} (HTTP ${probe.status}). Спершу задеплоїти.`);

  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host, key, keyLocation: keyUrl, urlList: urls }),
  });

  console.log(`IndexNow ${host} → HTTP ${res.status} (${res.status === 200 || res.status === 202 ? 'прийнято' : 'перевір відповідь'})`);
  console.log(`  надіслано URL: ${urls.length}`);
  for (const u of urls.slice(0, 8)) console.log(`    ${u}`);
  if (urls.length > 8) console.log(`    … і ще ${urls.length - 8}`);
}

const [cmd, arg, arg2] = process.argv.slice(2);
try {
  if (cmd === 'new') cmdNew(arg);
  else if (cmd === 'publish') cmdPublish(arg);
  else if (cmd === 'date') cmdDate(arg, arg2);
  else if (cmd === 'build') cmdBuild();
  else if (cmd === 'indexnow') await cmdIndexNow();
  else console.log('Команди:\n  node tools/blog.mjs new <slug>\n  node tools/blog.mjs publish <slug>\n  node tools/blog.mjs date <slug> <РРРР-ММ-ДД>\n  node tools/blog.mjs build\n  node tools/blog.mjs indexnow <slug>... | <URL>... | --all | --kb   (після деплою)');
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
