/**
 * 記事の「購入の箱」（商品の写真・名前・容量・税込の値段・2つのボタン）を生成・更新するスクリプト
 *
 * 使い方:
 *   node data/build-buy-box.js            … 差分を表示するだけ（安全確認用）
 *   node data/build-buy-box.js --write    … 実際に記事へ反映
 *   node data/build-buy-box.js --check    … 調べるだけ。問題があれば終了コード1
 *   node data/build-buy-box.js --diff     … 差分表示のとき、変わる部分の中身も表示する
 *   ※ --write と差分表示は、飛ばした記事が1件でもあれば終了コード1を返す
 *
 * 仕様:
 *   - どの記事にどの商品を出すかは data/buy-box.json に書く（その記事がもともと紹介している商品だけ）
 *   - 商品の名前・容量・値段・STORESのURL・写真は、商品ページ（products/<商品>.html）から読む
 *       値段＝構造化データ（Product）の offers.price（ページに出ている値段と同じかも確かめる）
 *       名前・容量＝ページ末の購入欄（cta-name・cta-volume）
 *       STORESのURL＝構造化データの offers.url（ページのボタンに同じURLがあるかも確かめる）
 *       写真＝構造化データの image（/images/ の webp）
 *     → 商品ページの値段や容量が変わったら、--check が「未反映」と知らせる。--write で箱も同じになる
 *   - 成分の記事（buy-box.json に ingredient がある記事）は、data/ingredients.json の全成分と
 *     商品ページの全成分の欄に、その名前がある商品だけ。なければその記事は飛ばす（箱を出さない）
 *   - 置き場所: 上の箱＝結論の箱（<div class="conclusion-box">）のすぐ後。下の箱＝商品CTA（<!-- CTA:END -->）のすぐ後。
 *     すでにマーカーがあれば、場所はそのままで中身だけ差し替える（手で別の場所にマーカーを置いてもよい）
 *   - マーカー: <!-- BUYBOX:TOP:START --> 〜 <!-- BUYBOX:TOP:END -->、<!-- BUYBOX:BOTTOM:START --> 〜 <!-- BUYBOX:BOTTOM:END -->
 *     CSS は /* BUYBOX:CSS:START *\/ 〜 /* BUYBOX:CSS:END *\/（<head> の <style> の最後に入れる）
 *   - buy-box.json から外した箱（top・bottom の片方、または記事ごと）は、--write でマーカーごと取り除く
 *   - CRLF のファイルは CRLF のまま書く
 *   - 計測用のスクリプトは入れない。位置ごとの計測はクラス名で分ける
 *       buy-cta-top-stores／buy-cta-bottom-stores … STORESへ（GA4の拡張計測の外部リンククリックで見られる）
 *       buy-cta-top-page／buy-cta-bottom-page     … サイトの商品ページへ
 *   - 箱に入れる文は、下の TITLE・NOTE とボタンの言葉だけ（成分や効き目の言葉は入れない）
 *   - ボタンの読み上げ用の名前（aria-label）は、見える文字をそのまま先頭に置き、あとに商品名を付ける
 *       （声で操作する人が、見えている言葉のままで押せるように）
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const BLOG = path.join(ROOT, "blog");
const DATA = path.join(__dirname, "buy-box.json");
const INGR = path.join(__dirname, "ingredients.json");

const args = process.argv.slice(2);
const WRITE = args.includes("--write");
const CHECK = args.includes("--check");
const SHOW_DIFF = args.includes("--diff");

const POSITIONS = ["top", "bottom"];
const MARK = {
  top: { start: "<!-- BUYBOX:TOP:START -->", end: "<!-- BUYBOX:TOP:END -->" },
  bottom: { start: "<!-- BUYBOX:BOTTOM:START -->", end: "<!-- BUYBOX:BOTTOM:END -->" },
};
const CSS_START = "/* BUYBOX:CSS:START */";
const CSS_END = "/* BUYBOX:CSS:END */";
const SITE = "https://www.luminove.online";
const STORE = "https://luminove.stores.jp/";
const TITLE = "この記事で紹介している商品";
const NOTE = "<span>「ショップで見る」を押すと、</span><span>お店（STORES）のページが開きます。</span>";
const LINK = 'target="_blank" rel="noopener"';

const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const strip = s => String(s).replace(/<[^>]+>/g, "");

const data = JSON.parse(fs.readFileSync(DATA, "utf8"));
const ARTICLES = data.articles || {};
const PHOTO_POS = data.photo_position || {};
const ingrData = JSON.parse(fs.readFileSync(INGR, "utf8"));

// ---------------------------------------------------------------- 商品ページから読む
// webp の縦横（img の width・height に書く）
function webpSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 30 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") return null;
  const cc = b.toString("ascii", 12, 16);
  if (cc === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (cc === "VP8L") { const n = b.readUInt32LE(21); return { w: (n & 0x3fff) + 1, h: ((n >>> 14) & 0x3fff) + 1 }; }
  if (cc === "VP8X") return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
  return null;
}

const productCache = new Map();
function loadProduct(id) {
  if (productCache.has(id)) return productCache.get(id);
  const out = (() => {
    if (!/^[a-z0-9-]+$/.test(id)) return { error: `商品の指定が正しくありません: ${id}` };
    const rel = `products/${id}.html`;
    const file = path.join(ROOT, "products", id + ".html");
    if (!fs.existsSync(file)) return { error: `商品ページがありません: ${rel}` };
    const html = fs.readFileSync(file, "utf8");

    let ld = null;
    for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      try { const d = JSON.parse(m[1]); if (d && d["@type"] === "Product") { ld = d; break; } } catch (e) { /* 読めないものは飛ばす */ }
    }
    if (!ld) return { error: `${rel}: 構造化データ（Product）が読めません` };
    const offer = ld.offers || {};

    const price = Number(offer.price);
    if (!Number.isInteger(price) || price <= 0) return { error: `${rel}: 構造化データの値段が読めません（${offer.price}）` };
    const shown = [...html.matchAll(/<p class="price">([\s\S]*?)<\/p>/g)].map(m => Number(strip(m[1]).replace(/[^\d]/g, "")));
    if (!shown.length) return { error: `${rel}: ページに値段（class="price"）が見つかりません` };
    if (shown.some(n => n !== price)) return { error: `${rel}: ページの値段（${[...new Set(shown)].join("・")}）と構造化データの値段（${price}）が違います` };

    const url = offer.url;
    if (typeof url !== "string" || !url.startsWith(STORE) || /["<>\s]/.test(url)) return { error: `${rel}: STORESのURLが読めません（${url}）` };
    if (!html.includes(`<a href="${url}" ${LINK} class="btn-primary"`)) return { error: `${rel}: ページの「STORESで購入する」ボタンに、構造化データと同じURLがありません（${url}）` };

    const nameM = html.match(/<p class="cta-name">([\s\S]*?)<\/p>/);
    const volM = html.match(/<p class="cta-volume">([\s\S]*?)<\/p>/);
    if (!nameM || !volM) return { error: `${rel}: ページ末の購入欄（cta-name・cta-volume）が見つかりません` };
    const nameHtml = nameM[1].trim();
    if (/[<>]/.test(nameHtml.replace(/<\/?span>/g, ""))) return { error: `${rel}: 商品名に span 以外のタグがあります` };
    const name = strip(nameHtml).replace(/\s+/g, " ").trim();
    if (name !== ld.name) return { error: `${rel}: 購入欄の商品名（${name}）と構造化データの商品名（${ld.name}）が違います` };
    const volume = strip(volM[1]).replace(/\s+/g, " ").trim();
    if (!volume) return { error: `${rel}: 容量が空です` };

    const img = typeof ld.image === "string" && ld.image.startsWith(SITE + "/") ? ld.image.slice(SITE.length) : "";
    if (!/^\/images\/[A-Za-z0-9._-]+\.webp$/.test(img)) return { error: `${rel}: 写真（構造化データの image）が /images/ の webp ではありません（${ld.image}）` };
    const imgFile = path.join(ROOT, img.slice(1));
    if (!fs.existsSync(imgFile)) return { error: `${rel}: 写真のファイルがありません（${img}）` };
    const size = webpSize(imgFile);
    if (!size) return { error: `${rel}: 写真の大きさが読めません（${img}）` };

    const sec = (html.match(/<!-- INGREDIENTS:START -->([\s\S]*?)<!-- INGREDIENTS:END -->/) || [])[1] || "";
    return { id, name, nameHtml, volume, price, url, img, w: size.w, h: size.h, ingredientsHtml: sec };
  })();
  productCache.set(id, out);
  return out;
}

// 全成分にその名前があるか（data/ingredients.json の確認済みの全成分と、商品ページの全成分の欄の両方で見る）
function hasIngredient(p, word) {
  const row = (ingrData.products || []).find(x => x.page === `/products/${p.id}.html`);
  if (!row || row.verified !== true) return false;
  const lists = [row.ingredients || "", ...(Array.isArray(row.components) ? row.components.map(c => c.ingredients || "") : [])];
  const inData = lists.some(t => t.split(/,\s+|、/).map(s => s.trim()).includes(word));
  return inData && p.ingredientsHtml.includes(word);
}

// ---------------------------------------------------------------- 部品
const yen = n => "¥" + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// 箱1つ分（1行目のインデントは呼び出し側の行頭に任せる。2行目からは indent を頭に付ける）
function buildBox(slug, pos, products, indent) {
  const m = MARK[pos];
  const item = p => {
    const op = PHOTO_POS[p.id];
    const style = op ? ` style="object-position:${esc(op)}"` : "";
    return [
      `      <li class="buy-item">`,
      `        <a class="buy-img buy-cta-${pos}-page" href="/products/${p.id}.html" tabindex="-1" aria-hidden="true"><img src="${esc(p.img)}" width="${p.w}" height="${p.h}"${style} alt="" loading="lazy" decoding="async" /></a>`,
      `        <div class="buy-info">`,
      `          <p class="buy-name">${p.nameHtml}</p>`,
      `          <p class="buy-price"><span class="vol">${esc(p.volume)}</span>${yen(p.price)}<span class="tax">（税込）</span></p>`,
      `        </div>`,
      `        <div class="buy-actions">`,
      `          <a class="buy-btn buy-btn-primary buy-cta-${pos}-stores" href="${esc(p.url)}" ${LINK} aria-label="ショップで見る（STORES）：${esc(p.name)}">ショップで見る<small>（STORES）</small></a>`,
      `          <a class="buy-btn buy-btn-sub buy-cta-${pos}-page" href="/products/${p.id}.html" aria-label="商品ページを見る：${esc(p.name)}">商品ページを見る</a>`,
      `        </div>`,
      `      </li>`,
    ];
  };
  const lines = [
    m.start,
    `<aside class="buy-box buy-box--${pos}" aria-labelledby="buy-box-${pos}-title" data-slug="${esc(slug)}">`,
    `  <div class="buy-box-inner">`,
    `    <p class="buy-box-title" id="buy-box-${pos}-title">${TITLE}</p>`,
    `    <ul class="buy-list">`,
    ...products.flatMap(item),
    `    </ul>`,
    `    <p class="buy-note">${NOTE}</p>`,
    `  </div>`,
    `</aside>`,
    m.end,
  ];
  return lines.map((l, i) => (i ? indent : "") + l).join("\n");
}

// ---------------------------------------------------------------- CSS（各行は4スペースで字下げして入れる）
const CSS = `
/* 購入の箱（data/build-buy-box.js が管理。直すときはスクリプト側を直して --write） */
.buy-box { max-width: 720px; margin: 0 auto 2.5rem; padding: 0 5%; }
.article-body + .buy-box--bottom { margin-top: -3.5rem; margin-bottom: 3rem; }
.buy-box-inner { background: var(--warm-white); border: 1px solid var(--green-pale); border-radius: var(--radius); padding: 1.2rem 1.5rem 1.1rem; }
.buy-box-title { font-size: .72rem; letter-spacing: .15em; font-weight: 600; color: var(--green-mid); line-height: 1.6; margin: 0 0 .3rem; }
.buy-list { list-style: none; margin: 0; padding: 0; }
.buy-item { display: grid; grid-template-columns: 88px minmax(0,1fr) auto; grid-template-areas: "img info actions"; column-gap: 1.1rem; align-items: center; padding: .9rem 0; border-top: 1px solid var(--green-pale); }
.buy-item:first-child { border-top: 0; padding-top: .5rem; }
.buy-img { grid-area: img; display: block; aspect-ratio: 1; border-radius: 8px; border: 1px solid var(--green-pale); background: #fff; overflow: hidden; }
.buy-img img { width: 100%; height: 100%; object-fit: cover; }
.buy-info { grid-area: info; min-width: 0; }
.buy-name { font-size: .95rem; font-weight: 600; color: var(--text-dark); line-height: 1.6; margin: 0 0 .2rem; }
.buy-name span { display: inline-block; }
.buy-price { font-size: .95rem; font-weight: 500; color: var(--text-dark); line-height: 1.6; margin: 0; }
.buy-price .vol { font-size: .8rem; font-weight: 400; color: var(--text-mid); margin-right: .4rem; }
.buy-price .tax { font-size: .75rem; font-weight: 400; color: var(--text-mid); }
.buy-actions { grid-area: actions; display: flex; flex-direction: column; gap: .45rem; }
.buy-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: .45rem 1.2rem; border-radius: 50px; font-size: .8rem; font-weight: 500; letter-spacing: .04em; line-height: 1.45; text-align: center; white-space: nowrap; transition: background var(--transition), transform var(--transition); }
.buy-btn small { font-size: .88em; }
.buy-btn-primary { background: var(--green-deep); color: #fff; }
.buy-btn-primary:hover { background: var(--green-mid); transform: translateY(-2px); }
.buy-btn-sub { background: #fff; color: var(--green-deep); border: 1px solid var(--green-light); }
.buy-btn-sub:hover { background: var(--green-mist); transform: translateY(-2px); }
.buy-note { font-size: .75rem; color: var(--text-mid); line-height: 1.7; margin: .2rem 0 0; padding-top: .7rem; border-top: 1px solid var(--green-pale); }
.buy-note span { display: inline-block; }
@media (max-width: 640px) {
  .buy-box-inner { padding: 1.1rem 1rem 1rem; }
  .buy-item { grid-template-columns: 76px minmax(0,1fr); grid-template-areas: "img info" "actions actions"; column-gap: .9rem; row-gap: .7rem; }
  .buy-actions { flex-direction: row; flex-wrap: wrap; gap: .4rem; }
  .buy-btn { flex: 1 1 auto; min-height: 44px; padding: .45rem .7rem; font-size: .78rem; letter-spacing: .02em; }
}
@media (max-width: 389px) {
  .buy-btn { padding: .45rem .5rem; font-size: .76rem; letter-spacing: 0; }
}`;

function cssBlock(eol) {
  const lines = [CSS_START, ...CSS.replace(/^\n/, "").split("\n"), CSS_END];
  return lines.map(l => "    " + l).join(eol) + eol;
}

// ---------------------------------------------------------------- 差し込み
const toEol = (s, eol) => s.replace(/\r?\n/g, eol);
const lineStart = (html, i) => html.lastIndexOf("\n", i - 1) + 1;
const blockRe = pos => new RegExp(reEsc(MARK[pos].start) + "[\\s\\S]*?" + reEsc(MARK[pos].end));
const CSS_RE = new RegExp("[ \\t]*" + reEsc(CSS_START) + "[\\s\\S]*?" + reEsc(CSS_END) + "[ \\t]*\\r?\\n");

// <div …> の開始位置から、対応する </div> の直後の位置を返す
function endOfDiv(html, open) {
  const re = /<div\b|<\/div>/g;
  re.lastIndex = open;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    if (m[0] === "</div>") { if (--depth === 0) return m.index + m[0].length; }
    else depth++;
  }
  return -1;
}

function upsertCss(html, eol) {
  const block = cssBlock(eol);
  if (CSS_RE.test(html)) return { html: html.replace(CSS_RE, () => block) };
  const head = html.indexOf("</head>");
  const close = html.lastIndexOf("</style>", head < 0 ? html.length : head);
  if (close < 0) return { html, warn: "<head> の </style> が見つかりません" };
  const at = lineStart(html, close);
  const prefix = html.slice(at, close).trim() ? eol : "";
  const insertAt = prefix ? close : at;
  return { html: html.slice(0, insertAt) + prefix + block + html.slice(insertAt) };
}

// 箱を入れる（あれば中身だけ差し替え、なければ決まった場所へ）
function upsertBox(html, slug, pos, products, eol) {
  const re = blockRe(pos);
  const found = re.exec(html);
  if (found) {
    const indent = html.slice(lineStart(html, found.index), found.index).match(/^[ \t]*/)[0];
    const block = toEol(buildBox(slug, pos, products, indent), eol);
    return { html: html.slice(0, found.index) + block + html.slice(found.index + found[0].length) };
  }
  let at = -1, anchor = -1;
  if (pos === "top") {
    anchor = html.indexOf('<div class="conclusion-box">');
    if (anchor < 0) return { html, warn: '結論の箱（<div class="conclusion-box">）が見つかりません' };
    if (html.indexOf('<div class="conclusion-box">', anchor + 1) >= 0) return { html, warn: "結論の箱が2つ以上あります" };
    at = endOfDiv(html, anchor);
    if (at < 0) return { html, warn: "結論の箱の終わりが見つかりません" };
  } else {
    anchor = html.indexOf("<!-- CTA:END -->");
    if (anchor < 0) return { html, warn: "商品CTA（<!-- CTA:END -->）が見つかりません" };
    at = anchor + "<!-- CTA:END -->".length;
  }
  const indent = html.slice(lineStart(html, anchor), anchor).match(/^[ \t]*/)[0];
  const block = toEol(buildBox(slug, pos, products, indent), eol);
  return { html: html.slice(0, at) + eol + eol + indent + block + html.slice(at) };
}

// 箱を取り除く（入れるときに足した、前の空行と字下げごと）
function removeBox(html, pos, eol) {
  const m = blockRe(pos).exec(html);
  if (!m) return html;
  const ls = lineStart(html, m.index), e = m.index + m[0].length, E2 = eol + eol;
  if (html.slice(ls - E2.length, ls) === E2 && /^[ \t]*$/.test(html.slice(ls, m.index))) return html.slice(0, ls - E2.length) + html.slice(e);
  return html.slice(0, m.index) + html.slice(e);
}

// ---------------------------------------------------------------- 実行
function articleFiles() {
  return fs.readdirSync(BLOG).filter(f => f.endsWith(".html") && f !== "index.html").sort();
}

// 行単位の差分（LCS）。変わったまとまりごとに { line, del, add } を返す
function lineDiff(a, b) {
  const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let e = 0; while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
  const a2 = A.slice(s, A.length - e), b2 = B.slice(s, B.length - e);
  const n = a2.length, m = b2.length, W = m + 1;
  const L = new Int32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i * W + j] = a2[i] === b2[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  const hunks = []; let cur = null, i = 0, j = 0;
  const flush = () => { if (cur) { hunks.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && a2[i] === b2[j]) { flush(); i++; j++; }
    else if (j < m && (i >= n || L[i * W + j + 1] >= L[(i + 1) * W + j])) { (cur = cur || { line: s + i + 1, del: [], add: [] }).add.push(b2[j++]); }
    else { (cur = cur || { line: s + i + 1, del: [], add: [] }).del.push(a2[i++]); }
  }
  flush();
  return hunks;
}

function report(rel, before, after) {
  if (before === after) return false;
  const hunks = lineDiff(before, after);
  const del = hunks.reduce((t, h) => t + h.del.length, 0), add = hunks.reduce((t, h) => t + h.add.length, 0);
  console.log(`  ${WRITE ? "反映" : "変更予定"}  ${rel}  （${hunks.map(h => h.line + "行目").join("・")}　-${del}行 +${add}行）`);
  if (SHOW_DIFF) {
    for (const h of hunks) {
      console.log(`    @@ ${h.line}行目`);
      h.del.forEach(l => console.log("    - " + l));
      h.add.forEach(l => console.log("    + " + l));
    }
  }
  return true;
}

// 記事ごとの「今の中身」と「反映後の中身」を作る（書き込みはしない）
function planArticle(f) {
  const file = path.join(BLOG, f);
  const rel = "blog/" + f;
  const slug = f.replace(/\.html$/, "");
  const conf = ARTICLES[slug];
  const before = fs.readFileSync(file, "utf8");
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  let html = before;
  const used = [];

  if (conf) {
    for (const key of Object.keys(conf)) if (![...POSITIONS, "ingredient"].includes(key)) return { rel, skip: `buy-box.json に知らない項目があります（${key}）` };
    if (conf.ingredient !== undefined && (typeof conf.ingredient !== "string" || !conf.ingredient.trim())) return { rel, skip: "buy-box.json の ingredient が空です" };
  }
  for (const pos of POSITIONS) {
    const ids = conf && conf[pos];
    if (ids === undefined) { html = removeBox(html, pos, eol); continue; }
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) return { rel, skip: `buy-box.json の ${pos} が正しくありません（商品を1つ以上、重ならないように）` };
    const products = ids.map(loadProduct);
    const bad = products.find(p => p.error);
    if (bad) return { rel, skip: bad.error };
    if (conf.ingredient) {
      const no = products.filter(p => !hasIngredient(p, conf.ingredient));
      if (no.length) return { rel, skip: `全成分に「${conf.ingredient}」が確かめられない商品があります（${no.map(p => p.id).join("・")}）。箱には出せません` };
    }
    const r = upsertBox(html, slug, pos, products, eol);
    if (r.warn) return { rel, skip: r.warn };
    html = r.html;
    used.push(...products);
  }
  if (used.length) {
    const css = upsertCss(html, eol);
    if (css.warn) return { rel, skip: css.warn };
    html = css.html;
  } else if (CSS_RE.test(html)) {
    html = html.replace(CSS_RE, "");
  }
  return { file, rel, slug, before, after: html, products: used };
}

const known = new Set(articleFiles().map(f => f.replace(/\.html$/, "")));
const plans = articleFiles().map(planArticle);
for (const slug of Object.keys(ARTICLES)) if (!known.has(slug)) plans.push({ rel: `blog/${slug}.html`, skip: "buy-box.json にある記事が見つかりません" });

// git に登録されている（コミット済み、または git add 済み）ファイル。git が使えなければ null
function trackedFiles(paths) {
  if (!paths.length) return new Set();
  try {
    const out = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--", ...paths], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return new Set(out.split("\0").filter(Boolean));
  } catch (e) {
    return null;
  }
}

function runCheck() {
  const problems = [];
  let boxes = 0;
  for (const p of plans) {
    if (p.skip) { problems.push(`${p.rel}: ${p.skip}`); continue; }
    if (p.before !== p.after) problems.push(`${p.rel}: 未反映（--write で直ります。商品ページの値段・容量・URLが変わったか、buy-box.json を変えたときに出ます）`);
    for (const pos of POSITIONS) {
      const count = p.after.split(MARK[pos].start).length - 1;
      if (count > 1) problems.push(`${p.rel}: 箱（${pos}）が${count}個あります`);
      boxes += count;
      const m = blockRe(pos).exec(p.after);
      const ds = m && (m[0].match(/data-slug="([^"]*)"/) || [])[1];
      if (m && ds !== p.slug) problems.push(`${p.rel}: data-slug（${ds === undefined ? "なし" : ds}）とファイル名（${p.slug}）が食い違っています`);
    }
  }
  // 箱が使う写真が git に登録されているか（登録し忘れると本番で写真が切れる）
  const imgs = [...new Set(plans.filter(p => !p.skip).flatMap(p => p.products.map(x => x.img.slice(1))))].sort();
  const tracked = trackedFiles(imgs);
  if (tracked === null) console.log("  （git で確かめられなかったため、写真が git に登録されているかは調べていません）");
  else for (const rel of imgs) if (!tracked.has(rel)) problems.push(`git 未登録: ${rel}`);

  if (problems.length) {
    problems.forEach(s => console.log("  ✗ " + s));
    console.log(`\n  問題 ${problems.length}件`);
    process.exit(1);
  }
  console.log(`  問題なし（箱のある記事 ${plans.filter(p => p.products && p.products.length).length}件・箱 ${boxes}個・写真 ${imgs.length}件）`);
}

if (CHECK) { runCheck(); process.exit(0); }

let changed = 0, same = 0, skipped = 0;
for (const p of plans) {
  if (p.skip) { console.log(`  ⚠ ${p.rel}: ${p.skip}（飛ばします）`); skipped++; continue; }
  if (report(p.rel, p.before, p.after)) {
    changed++;
    if (WRITE) fs.writeFileSync(p.file, p.after);
  } else same++;
}
console.log(`\n  ${WRITE ? "反映" : "変更予定"} ${changed} / 変更なし ${same} / 飛ばした ${skipped}`);
console.log(`  箱のある記事: ${plans.filter(p => p.products && p.products.length).map(p => p.slug).join(", ") || "なし"}`);
if (!WRITE) console.log("\n  ※ドライラン。実際に反映するには --write を付けて実行してください。");
if (skipped) { console.log(`\n  飛ばした対象が${skipped}件あります（終了コード1）`); process.exit(1); }
