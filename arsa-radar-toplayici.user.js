// ==UserScript==
// @name         Arsa Radarı Toplayıcı
// @namespace    arsa-radar
// @version      0.6.1
// @description  Emlakjet, Hepsiemlak ve Sahibinden ilan sayfalarındaki arsa/tarla ilanlarını kaydeder; fiyat geçmişini tutar ve Arsa Radarı paneline aktarır.
// @match        https://www.emlakjet.com/*
// @match        https://www.hepsiemlak.com/*
// @match        https://www.sahibinden.com/*
// @match        https://m.sahibinden.com/*
// @match        https://ramsey-commits.github.io/ramsey-radar/*
// @updateURL    https://ramsey-commits.github.io/ramsey-radar/arsa-radar-toplayici.user.js
// @downloadURL  https://ramsey-commits.github.io/ramsey-radar/arsa-radar-toplayici.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      nominatim.openstreetmap.org
// @connect      overpass-api.de
// @connect      api.opentopodata.org
// @connect      photon.komoot.io
// @connect      overpass.kumi.systems
// @connect      overpass.private.coffee
// @connect      maps.mail.ru
// @connect      overpass.osm.ch
// @connect      www.sahibinden.com
// @connect      www.emlakjet.com
// @connect      www.hepsiemlak.com
// @connect      shbd.io
// @connect      sahibinden.com
// @connect      emlakjet.com
// @connect      hepsiemlak.com
// @connect      api.open-meteo.com
// @connect      archive-api.open-meteo.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  const SURUM = '0.6.1';
  const KEY = 'ilanlar', META = 'meta';

  /* ---------- depolama ---------- */
  const db = () => GM_getValue(KEY, {});
  const meta = () => GM_getValue(META, { sonAktarim: null });
  const saveDb = (d) => GM_setValue(KEY, d);
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const now = () => new Date().toISOString();
  const PANEL_URL = 'https://ramsey-commits.github.io/ramsey-radar/';

  /* ---------- metin çözümleyiciler ---------- */
  const T = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const sayi = (s) => { if (!s) return null; const m = String(s).replace(/\s/g, '').match(/[\d.]+(,\d+)?/); if (!m) return null; return parseFloat(m[0].replace(/\./g, '').replace(',', '.')); };
  const AYLAR = { ocak: 1, şubat: 2, mart: 3, nisan: 4, mayıs: 5, haziran: 6, temmuz: 7, ağustos: 8, eylül: 9, ekim: 10, kasım: 11, aralık: 12 };
  function tarih(s) {
    if (!s) return '';
    s = s.toLocaleLowerCase('tr');
    let m = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    m = s.match(/(\d{1,2})\s+([a-zçğıöşü]+)\s+(\d{4})/);
    if (m && AYLAR[m[2]]) return `${m[3]}-${String(AYLAR[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return '';
  }
  const HARF = 'a-zçğıöşüâîû';
  const W = (kok, ek) => new RegExp(`(^|[^${HARF}])${kok}(${ek || ''})?(?![${HARF}])`);
  const R_BAG = W('bağ', 'ı|ları|lar|da|ında|evi|evli'), R_BAHCE = W('bahçe', 'si|ler|leri|de|sinde'), R_TARLA = W('tarla', 'sı|lar|ları|da|sında'),
    R_ARAZI = W('arazi', 'si|ler|leri'), R_ARSA = W('arsa', 'sı|lar|ları|da|sı');
  function vasifBul(...metinler) {
    const s = metinler.filter(Boolean).join(' ').toLocaleLowerCase('tr');
    if (/turizm|turistik/.test(s)) return 'Turizm imarlı';
    if (/konut|villa|imarlı|imarli|ticari/.test(s) && !R_TARLA.test(s) && !R_BAG.test(s)) return 'Konut imarlı';
    if (R_BAG.test(s) || /üzüm/.test(s)) return 'Bağ';
    if (R_BAHCE.test(s) || /zeytin|ceviz|meyve/.test(s)) return 'Bahçe';
    if (R_TARLA.test(s) || R_ARAZI.test(s) || /tarım/.test(s)) return 'Tarla';
    if (R_ARSA.test(s)) return 'Arsa';
    return 'Diğer';
  }
  /** Metinden alan: "19.066m²", "2877 m2", "37 dönüm", "4,5 dönüm" */
  function alanBul(s) {
    s = (s || '').toLocaleLowerCase('tr');
    let m = s.match(/([\d.,]+)\s*(m²|m2|metrekare|mt2)/);
    if (m) { const v = sayi(m[1]); if (v > 20) return v; }
    m = s.match(/([\d.,]+)\s*dönüm/);
    if (m) { const v = parseFloat(m[1].replace(/\./g, '').replace(',', '.')); if (v > 0 && v < 100000) return Math.round(v * 1000); }
    return null;
  }
  function tapuBul(deger, aciklama) {
    const s = ((deger || '') + ' ' + (aciklama || '')).toLocaleLowerCase('tr');
    if (/hisseli|hisse(si)?\s|payl[ıi]/.test(s) && !/müstakil|tek tapu/.test((deger || '').toLocaleLowerCase('tr'))) return 'Hisseli';
    if (/müstakil|tek tapu/.test(s)) return 'Müstakil';
    return 'Bilinmiyor';
  }
  function bayraklar(aciklama) {
    const s = (aciklama || '').toLocaleLowerCase('tr');
    return {
      yol: /yolu aç|yola cephe|yol cephe|asfalt|kadastro yolu|yol kenar/.test(s),
      elektrik: /elektri/.test(s),
      su: /kuyu|sulu|şebeke suyu|su mevcut|suyu var/.test(s),
    };
  }
  /* İlan metnindeki risk ve imar ifadeleri: panel bunları kodla gösterir (metnin kendisi saklanmaz) */
  const ISARET = {
    yolyok: /yolu?\s+(yok|bulunmamakta|bulunmuyor|olmayan)|yolsuz|yola\s+cephesi\s+(yok|bulunmamakta)|yol\s+hakkı\s+yok/,
    kadastroyolu: /kadastro(\s+|-)yolu/,
    serh: /şerh/, haciz: /haciz|hacizli|icralık|icradan\s+satılık|icra\s+kayd/, ipotek: /ipotekli|ipotek\s+(var|mevcut)/,
    tapusuz: /tapusuz|tahsisli|tapu\s+tahsis|zilliyet|hisse\s+senedi\s+ile|senetle\s+satış|noter\s+satış/,
    elbirligi: /elbirliği|intikal(i)?\s+(yapılmamış|yok|yapılacak)|veraset|mirasçı/,
    mera: /(^|[^a-zçğıöşü])mera(sı|ya|da|lık)?([^a-zçğıöşü]|$)/, orman: /orman(a)?\s+(sınır|bitişik|içinde|vasıflı)|2\s*b\s+arazi|2b\s/,
    sit: /sit\s+alan|arkeolojik/, taskin: /dere\s+yatağı|taşkın/, zeytin: /zeytinlik|zeytin\s+ağac/,
    imar18: /18\.?\s*madde|imar\s+uygulaması|düzenleme\s+ortaklık|(^|[^a-zçğıöşü])dop([^a-zçğıöşü]|$)/, kooperatif: /kooperatif/,
    imarsinir: /imar\s+sınır|imara\s+(sıfır|bitişik|komşu|yakın|çok\s+yakın)|imar(a)?\s+(açılacak|açılması|girecek|alınacak)|imar\s+çalışma|plana?\s+(dahil|içinde|girecek)|imarlı\s+parsellere\s+(komşu|bitişik)|imar\s+bekleniyor/,
    yapiizni: /(bağ\s*evi|tarım\s*evi|ev|bina|konut|ahşap\s+ev)\s+(yapılabilir|yapma\s+izni|yapımına\s+uygun)|%\s*5\s+(emsal|yapı)|yapılaşmaya\s+uygun/,
  };
  function metinOzet(metin) {
    const s = (metin || '').toLocaleLowerCase('tr').replace(/\s+/g, ' ');
    const isaret = Object.keys(ISARET).filter((k) => ISARET[k].test(s));
    let hisseOran = '';
    const m = s.match(/(\d+)\s*\/\s*(\d+)\s*(hisse|pay)/) || s.match(/(hisse|pay)(si|sı)?\s*:?\s*(\d+)\s*\/\s*(\d+)/) || s.match(/%\s*(\d+)\s*(hisse|pay)/) || s.match(/(hisse|pay)(si|sı)?\s*%\s*(\d+)/);
    if (m) hisseOran = m[0].replace(/\s+/g, ' ').trim();
    const harf = s.replace(/[^a-zçğıöşü]/g, '').slice(0, 600);
    let h = 5381; for (let i = 0; i < harf.length; i++) h = ((h << 5) + h + harf.charCodeAt(i)) | 0;
    return { isaret, hisseOran, ahash: harf.length > 60 ? (h >>> 0).toString(36) : '' };
  }
  function fotoSayisi() {
    const t = T(D.body).slice(0, 200000);
    const m = t.match(/(\d{1,3})\s*fotoğraf/i) || t.match(/\b1\s*\/\s*(\d{1,3})\b/);
    return m ? +m[1] : null;
  }
  function saticiAdi() {
    const a = D.querySelector('a[href*="/emlak-ofisleri/"],a[href*="/emlak-ofisi/"],[class*=storeName],[class*=store-name],[class*=firm-name],[class*=firmName],[class*=owner-name],[class*=ownerName],[class*=realtor-name],.username-info-area h5,.storeInfo h3');
    return a ? T(a).slice(0, 60) : '';
  }

  /* Ayrıştırıcılar D (belge) ve L (adres) üzerinden çalışır; böylece arka planda indirilen sayfalarda da kullanılabilir. */
  let D = document, L = location;
  function belgeIle(doc, url, fn) {
    const eD = D, eL = L, eC = CUR; D = doc; L = new URL(url); CUR = siteOf(L.host);
    try { return fn(); } finally { D = eD; L = eL; CUR = eC; }
  }
  /** Sayfadaki "etiket → değer" çiftleri: dt/dd, role=term/definition, li>strong+span, tr>th+td */
  function etiketler(root = D) {
    const out = {};
    const put = (k, v) => { k = T(k).replace(/:$/, ''); v = T(v); if (k && v && k.length < 40 && !(k in out)) out[k] = v; };
    root.querySelectorAll('dt,[role=term]').forEach((t) => {
      let d = t.nextElementSibling;
      if (!d || !(d.matches('dd,[role=definition]'))) d = t.parentElement && t.parentElement.querySelector('dd,[role=definition]');
      if (d) put(t, d);
    });
    root.querySelectorAll('li').forEach((li) => {
      const k = li.querySelector('strong,b,.label,[class*=label],[class*=key]');
      const v = li.querySelector('span,[class*=value]');
      if (k && v && k !== v && !k.contains(v)) put(k, v);
    });
    root.querySelectorAll('tr').forEach((tr) => { const c = tr.querySelectorAll('th,td'); if (c.length === 2) put(c[0], c[1]); });
    /* genel: iki-üç çocuklu satırlarda bilinen etiketler (Sahibinden mobil detay vb.) */
    root.querySelectorAll('li,div,p,section,a').forEach((el) => {
      const c = el.children; if (c.length < 2 || c.length > 3) return;
      const k = T(c[0]).replace(/:$/, ''); if (!k || k.length > 30 || !BILINEN.has(norm(k))) return;
      put(c[0], c[c.length - 1]);
    });
    return out;
  }
  const BILINEN = new Set(['fiyat', 'm2', 'm²', 'metrekare', 'ilantarihi', 'ilanno', 'emlaktipi', 'imardurumu', 'adano', 'parselno', 'paftano', 'tapudurumu', 'kimden', 'm2brüt', 'm2net']);
  const norm = (k) => String(k).toLocaleLowerCase('tr').replace(/[^a-z0-9çğıöşü²]/g, '');
  const al = (e, ...anahtarlar) => { for (const k of anahtarlar) for (const kk in e) if (norm(kk) === norm(k)) return e[kk]; return ''; };
  function koordinat() {
    for (const s of D.querySelectorAll('script[type="application/ld+json"]')) {
      try { const j = JSON.parse(s.textContent); const g = (Array.isArray(j) ? j : [j]).map((x) => x.geo || (x.mainEntity && x.mainEntity.geo)).find(Boolean); if (g && g.latitude) return [+g.latitude, +g.longitude]; } catch (e) {}
    }
    const html = D.documentElement.innerHTML.slice(0, 3e6);
    const m = html.match(/"lat(?:itude)?"\s*:\s*"?(3[5-9]\.\d{3,}|4[0-2]\.\d{3,})"?\s*,\s*"lo?ng?(?:itude)?"\s*:\s*"?(2[5-9]\.\d{3,}|3\d\.\d{3,}|4[0-5]\.\d{3,})/);
    if (m) return [+m[1], +m[2]];
    const d = D.querySelector('[data-lat][data-lon],[data-lat][data-lng],[data-latitude]');
    if (d) return [+(d.dataset.lat || d.dataset.latitude), +(d.dataset.lon || d.dataset.lng || d.dataset.longitude)];
    return [null, null];
  }

  /* ---------- site ayrıştırıcıları ---------- */
  const PANEL = /\.github\.io$/.test(location.hostname);
  const siteOf = (host) => (/emlakjet/.test(host) ? 'emlakjet' : /hepsiemlak/.test(host) ? 'hepsiemlak' : /sahibinden/.test(host) ? 'sahibinden' : 'panel');
  const SITE = siteOf(location.host);
  let CUR = SITE;

  function kayit(o) {
    return Object.assign({ kaynak: CUR, no: '', url: '', baslik: '', il: '', ilce: '', mah: '', m2: null, fiyat: null, vasif: 'Diğer', tapu: 'Bilinmiyor',
      ada: '', parsel: '', lat: null, lon: null, kimden: '', ilanT: '', yol: false, elektrik: false, su: false, aktif: true, seviye: 'liste',
      isaret: [], hisseOran: '', ahash: '', foto: null, satici: '' }, o);
  }

  const P = {
    emlakjet: {
      detayMi: () => /\/ilan\/.+-\d+\/?$/.test(L.pathname),
      kaldirildi: () => /yayından kaldırıldı/i.test(T(D.querySelector('main'))),
      detay() {
        const no = (L.pathname.match(/-(\d+)\/?$/) || [])[1];
        const e = etiketler();
        const h1 = T(D.querySelector('h1'));
        const tm = D.title.match(/([\d.]+)\s*TL\s*#(\d+)/);
        let fiyat = tm ? sayi(tm[1]) : null;
        if (!fiyat) { const p = [...D.querySelectorAll('main *')].find((x) => x.children.length === 0 && /^[\d.]+\s*₺$/.test(T(x))); fiyat = p ? sayi(T(p)) : null; }
        const harita = [...D.querySelectorAll('button,a')].find((b) => /Haritada Gör/i.test(T(b)));
        let konum = harita ? T(harita).replace(/Haritada Gör/i, '').trim().split(/\s*,\s*/) : [];
        if (konum.length < 2) { const bc = [...D.querySelectorAll('nav li')].map(T); konum = []; const s = bc.find((x) => /Satılık/.test(x) && x.split(' ').length > 3); if (s) konum = s.replace(/Satılık.*$/, '').trim().split(' ').reverse(); }
        const [mah, ilce, il] = konum.length >= 3 ? konum : ['', konum[0] || '', konum[1] || ''];
        const aciklama = T(D.querySelector('[aria-label="İlan Açıklaması"],section[class*=desc]')) || '';
        const [lat, lon] = koordinat();
        const sahibi = D.querySelector('a[href*="/emlak-ofisleri/"]') ? 'Emlakçı' : /sahibinden/i.test(h1) ? 'Sahibinden' : '';
        return kayit({ no: no || al(e, 'İlan Numarası'), url: L.origin + L.pathname, baslik: h1, il, ilce, mah: (mah || '').replace(/\s+(Köyü|Mahallesi)$/i, ''),
          m2: sayi(al(e, 'Metrekare', 'Brüt Metrekare', 'Net Metrekare')), fiyat,
          vasif: vasifBul(al(e, 'İmar Durumu'), al(e, 'Kategori')), tapu: tapuBul(al(e, 'Tapu Durumu'), aciklama),
          ada: al(e, 'Ada'), parsel: al(e, 'Parsel'), lat, lon, kimden: sahibi, ilanT: tarih(al(e, 'İlan Güncelleme Tarihi', 'İlan Tarihi')),
          ...bayraklar(aciklama + ' ' + h1), ...metinOzet(aciklama + ' ' + h1), foto: fotoSayisi(), satici: saticiAdi(), seviye: 'detay' });
      },
      kartlar() {
        const vasif = vasifBul(L.pathname.replace(/-/g, ' '));
        return [...D.querySelectorAll('article')].map((a) => {
          const link = a.querySelector('a[href*="/ilan/"]'); if (!link) return null;
          const href = new URL(link.getAttribute('href'), L.origin).href;
          const no = (href.match(/-(\d+)\/?$/) || [])[1]; if (!no) return null;
          const ps = [...a.querySelectorAll('p')].map(T);
          const loc = ps.find((x) => /^[^\d,]+,\s*[^\d,]+$/.test(x)) || '';
          const m2p = ps.find((x) => /m²/.test(x)) || T(a).match(/[\d.]+\s*m²/)?.[0] || '';
          const pr = [...a.querySelectorAll('*')].find((x) => x.children.length === 0 && /^[\d.]+\s*₺$/.test(T(x)));
          const [il, ilce] = loc.split(/\s*,\s*/);
          const baslik = T(a.querySelector('h2,h3')) || T(link);
          return { el: a, r: kayit({ no, url: href, baslik, il: il || '', ilce: ilce || '', m2: sayi(m2p.split('m²')[0]), fiyat: pr ? sayi(T(pr)) : null,
            vasif: vasif !== 'Diğer' ? vasif : vasifBul(baslik), tapu: tapuBul('', baslik), kimden: /sahibinden/i.test(baslik) ? 'Sahibinden' : '', ...bayraklar(baslik) }) };
        }).filter((x) => x && x.r.fiyat && x.r.m2);
      },
    },

    /* Hepsiemlak: sayfadaki schema.org verisi (RealEstateListing) + etiketler */
    hepsiemlak: {
      detayMi: () => /\/\d+-\d+\/?$/.test(L.pathname),
      kaldirildi: () => /yayında değil|yayından kaldırıl|ilan bulunamadı/i.test(T(D.querySelector('main') || D.body).slice(0, 4000)),
      detay() {
        const no = (L.pathname.match(/\/(\d+-\d+)\/?$/) || [])[1];
        const ld = heLD().find((x) => (x.url || x['@id'] || '').includes(no));
        const g = genelDetay(no);
        if (!ld) return g;
        const b = heKayit(ld);
        return kayit({ ...g, ...Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== '' && v != null && !(k === 'vasif' && v === 'Diğer') && !(k === 'tapu' && v === 'Bilinmiyor') && typeof v !== 'boolean')),
          ada: g.ada, parsel: g.parsel, ilanT: g.ilanT, lat: g.lat, lon: g.lon, tapu: g.tapu !== 'Bilinmiyor' ? g.tapu : b.tapu,
          isaret: g.isaret, hisseOran: g.hisseOran, ahash: g.ahash, foto: g.foto, satici: g.satici || b.satici, seviye: 'detay' });
      },
      kartlar() {
        const ld = heLD();
        if (ld.length) return ld.map((x) => {
          const r = heKayit(x); if (!r.no) return null;
          const a = D.querySelector(`a[href*="${r.no}"]`);
          return { el: a ? (a.closest('li,article,[class*=listing-item],[class*=list-view]') || a.parentElement) : null, r };
        }).filter(Boolean);
        return genelKartlar(/\/\d+-\d+\/?$/);
      },
    },
    /* Sahibinden: mobil/masaüstü liste satırları; detayda sayfa izleme verisi + etiketler */
    sahibinden: {
      detayMi: () => /\/ilan\/.+\/detay/.test(L.pathname),
      kaldirildi: () => /yayında değildir|yayından kaldırılmış|ilan bulunamadı/i.test(T(D.body).slice(0, 4000)),
      detay() {
        const no = (L.pathname.match(/-(\d+)\/detay/) || [])[1];
        const ptd = sbTrack();
        const g = genelDetay(no, ptd ? ptd.vars : {});
        if (ptd && ptd.locations) { const L = ptd.locations.filter((x) => x && x !== 'Türkiye'); g.il = L[0] || g.il; g.ilce = L[1] || g.ilce; g.mah = (L[3] || L[2] || g.mah || '').replace(/\s+(Köyü|Mah\.?|Mahallesi)$/i, ''); }
        if (!g.m2) g.m2 = alanBul(g.baslik);
        if (g.vasif === 'Diğer') g.vasif = vasifBul(g.baslik) !== 'Diğer' ? vasifBul(g.baslik) : 'Arsa';
        return g;
      },
      kartlar() {
        return [...D.querySelectorAll('li.search-result-item[data-id], tr.searchResultsItem[data-id]')].map((li) => {
          const no = li.dataset.id, a = li.querySelector('a[href*="/ilan/"]'); if (!no || !a) return null;
          const baslik = T(li.querySelector('.item-title,.classifiedTitle')) || a.getAttribute('title') || '';
          const fiyat = sayi(T(li.querySelector('.item-price,.searchResultsPriceValue,[class*=price]')));
          const loc = T(li.querySelector('.item-location,.searchResultsLocationValue,[class*=location]'));
          const attr = li.querySelector('.searchResultsAttributeValue');
          const m2 = (attr && sayi(T(attr)) > 20 ? sayi(T(attr)) : null) || alanBul(baslik);
          const parts = loc.split(/\s*,\s*/);
          const il = parts.length > 1 ? parts[0] : '', ilce = parts.length > 1 ? parts[1] : (loc.split(' ')[0] || '');
          const v = vasifBul(baslik);
          return { el: li, r: kayit({ no, url: new URL(a.getAttribute('href'), L.origin).href, baslik, il, ilce, m2, fiyat,
            vasif: v !== 'Diğer' ? v : 'Arsa', tapu: tapuBul('', baslik), ...bayraklar(baslik) }) };
        }).filter((x) => x && x.r.fiyat);
      },
    },
  };

  const HE_TIP = { tarla: 'Tarla', bag: 'Bağ', bahce: 'Bahçe', zeytinlik: 'Bahçe', 'imarli-konut': 'Konut imarlı', konutticaret: 'Konut imarlı', villa: 'Konut imarlı',
    'turistik-arsa': 'Turizm imarlı', turizm: 'Turizm imarlı', ticari: 'Diğer', sanayi: 'Diğer', 'depo-antrepo': 'Diğer' };
  function heLD() {
    const out = [];
    for (const s of D.querySelectorAll('script[type="application/ld+json"]')) {
      let j; try { j = JSON.parse(s.textContent); } catch (e) { continue; }
      for (const g of (j['@graph'] || (Array.isArray(j) ? j : [j]))) {
        if (g['@type'] === 'ItemList') (g.itemListElement || []).forEach((it) => it.item && out.push(it.item));
        else if (g['@type'] === 'RealEstateListing' || (Array.isArray(g['@type']) && g['@type'].includes('RealEstateListing'))) out.push(g);
      }
    }
    return out;
  }
  function heKayit(x) {
    const url = x.url || x['@id'] || ''; let path = ''; try { path = new URL(url, L.origin).pathname; } catch (e) {}
    const no = (path.match(/\/(\d+-\d+)\/?$/) || [])[1] || '';
    const seg = path.split('/')[2] || '';
    const addr = (x.about && x.about.address && x.about.address.streetAddress) || '';
    const [mahP, rest] = addr.split(/,\s*/); const [ilce, il] = (rest || '').split('/');
    const area = ((x.about && x.about.additionalProperty) || []).find((p) => /alan|m²|metrekare/i.test(p.name || ''));
    const seller = x.offers && x.offers.seller && x.offers.seller.name;
    const ad = x.name || '';
    return kayit({ no, url: url.startsWith('http') ? url : L.origin + path, baslik: ad, il: (il || '').trim(), ilce: (ilce || '').trim(), mah: (mahP || '').trim(),
      m2: area ? +area.value : alanBul(ad), fiyat: x.offers ? +x.offers.price : null, vasif: HE_TIP[seg] || vasifBul(seg.replace(/-/g, ' '), ad),
      tapu: tapuBul('', ad), kimden: seller ? (/^sahibinden$/i.test(seller) ? 'Sahibinden' : 'Emlakçı') : '', satici: seller && !/^sahibinden$/i.test(seller) ? String(seller).slice(0, 60) : '', ...bayraklar(ad) });
  }
  function sbTrack() {
    const s = D.getElementById('gaPageViewTrackingData'); if (!s) return null;
    const m = s.textContent.match(/pageTrackData\s*=\s*(\{[\s\S]*\})\s*;/); if (!m) return null;
    try { const j = JSON.parse(m[1]); const vars = {}; (j.customVars || []).forEach((v) => { if (v && v.name && v.value != null && v.value !== '') vars[v.name] = String(v.value); });
      return { vars, locations: j.locations || [], categories: j.categories || [], classified: j.classified || j.gaParisClassified || null }; } catch (e) { return null; }
  }

  function genelDetay(no, ek) {
    const e = Object.assign({}, ek || {}, etiketler());
    const h1 = T(D.querySelector('h1'));
    let fiyat = sayi(al(e, 'Fiyat'));
    if (!fiyat) { const p = [...D.querySelectorAll('h3,h2,span,div,p')].find((x) => x.children.length === 0 && /^[\d.]+\s*(TL|₺)$/.test(T(x))); fiyat = p ? sayi(T(p)) : null; }
    let bc = [...D.querySelectorAll('nav li, .breadcrumb li, [class*=breadcrumb] a, h2 a')].map(T).filter((x) => x && !/satılık|anasayfa|emlak|arsa|tarla|köyler|mahalleler/i.test(x));
    const yol = [...D.querySelectorAll('h2,h3,div,span,p,a')].find((x) => x.children.length <= 3 && /^[A-ZÇĞİÖŞÜ][^/\d]{1,25}\s*\/\s*[^/\d]{2,30}\s*\/\s*[^/\d]{2,45}$/.test(T(x)));
    if (yol) bc = T(yol).split(/\s*\/\s*/);
    const aciklama = T(D.querySelector('#classifiedDescription,[class*=description],[class*=Description]')) || '';
    const [lat, lon] = koordinat();
    return kayit({ no: no || al(e, 'İlan No', 'İlan no', 'İlan Numarası'), url: L.origin + L.pathname, baslik: h1,
      il: bc[0] || '', ilce: bc[1] || '', mah: (bc[2] || '').replace(/\s+(Köyü|Mah\.?|Mahallesi)$/i, ''),
      m2: sayi(al(e, 'm²', 'm2', 'Metrekare', 'Brüt / Net M2', 'Brüt m²', 'Net m²', 'Net Alan', 'Alan')) || alanBul(h1), fiyat,
      vasif: vasifBul(al(e, 'İmar Durumu', 'Emlak Tipi', 'Kategori'), h1), tapu: tapuBul(al(e, 'Tapu Durumu'), aciklama),
      ada: al(e, 'Ada No', 'Ada'), parsel: al(e, 'Parsel No', 'Parsel'), lat, lon, kimden: al(e, 'Kimden'), ilanT: tarih(al(e, 'İlan Tarihi', 'İlan Güncelleme Tarihi', 'Son Güncelleme Tarihi')),
      ...bayraklar(aciklama + ' ' + h1), ...metinOzet(aciklama + ' ' + h1), foto: fotoSayisi(), satici: saticiAdi(), seviye: 'detay' });
  }
  function genelKartlar(rx) {
    const seen = new Set();
    return [...D.querySelectorAll('a[href]')].filter((a) => rx.test(a.getAttribute('href') || '')).map((a) => {
      const href = new URL(a.getAttribute('href'), L.origin).href;
      if (seen.has(href)) return null; seen.add(href);
      let box = a; for (let i = 0; i < 6 && box.parentElement && !/[\d.]+\s*(TL|₺)/.test(T(box)); i++) box = box.parentElement;
      const txt = T(box);
      const fiyat = sayi((txt.match(/([\d.]{4,})\s*(TL|₺)/) || [])[1]);
      const m2 = sayi((txt.match(/([\d.]+)\s*m²/i) || [])[1]);
      const no = (href.match(/(\d+-\d+)\/?$/) || href.match(/-(\d+)\/detay/) || [])[1];
      return no && fiyat && m2 ? { el: box, r: kayit({ no, url: href, baslik: T(a) || txt.slice(0, 80), m2, fiyat, vasif: vasifBul(T(a)), tapu: tapuBul('', T(a)) }) } : null;
    }).filter(Boolean);
  }

  /* ---------- birleştirme ---------- */
  function upsert(list) {
    const d = db(); let yeni = 0, degisen = 0, dusen = 0;
    for (const r of list) {
      if (!r.no || !(r.fiyat > 0)) continue;
      const k = r.kaynak + ':' + r.no, cur = d[k], t = today();
      if (!cur) { d[k] = { ...r, id: r.kaynak + '-' + r.no, hist: [{ t, fiyat: r.fiyat }], ilk: t, son: t, guncel: now(), eksik: !(r.m2 > 0) }; if (r.m2 > 0) yeni++; continue; }
      if (r.m2 > 0 && cur.eksik) { cur.eksik = false; cur.guncel = now(); if (!(cur.m2 > 0)) yeni++; }
      if (cur.kalkis) { delete cur.kalkis; cur.guncel = now(); }
      const last = cur.hist[cur.hist.length - 1];
      if (last.fiyat !== r.fiyat) { if (r.fiyat < last.fiyat) dusen++; cur.hist.push({ t, fiyat: r.fiyat }); cur.fiyat = r.fiyat; cur.guncel = now(); degisen++; }
      for (const f of Object.keys(r)) {
        const v = r[f];
        if (v === '' || v == null || f === 'hist' || (Array.isArray(v) && (r.seviye !== 'detay' || JSON.stringify(v) === JSON.stringify(cur[f])))) continue;
        if ((f === 'vasif' && v === 'Diğer') || (f === 'tapu' && v === 'Bilinmiyor') || (f === 'seviye' && cur.seviye === 'detay')) continue;
        if (typeof v === 'boolean' && !v && cur[f]) continue;
        if (cur[f] !== v) { cur[f] = v; if (r.seviye === 'detay') cur.guncel = now(); }
      }
      if (cur.aktif === false) cur.guncel = now();
      cur.son = t; cur.aktif = true;
    }
    saveDb(d); return { yeni, degisen, dusen };
  }
  function pasifYap(no) { const d = db(), k = SITE + ':' + no; if (d[k] && d[k].aktif) { d[k].aktif = false; d[k].guncel = now(); saveDb(d); return true; } return false; }

  /* ---------- çevre: konum, mesafeler, rakım (OpenStreetMap + SRTM) ---------- */
  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.osm.ch/api/interpreter'];
  let iyiOverpass = GM_getValue('iyiOverpass', null);
  let sonHata = '';
  const YARICAP = { deniz: 60000, gol: 20000, irmak: 15000, dere: 3000, anaYol: 20000, yol: 8000, koy: 15000, kasaba: 40000, market: 10000, hastane: 40000, elektrik: 3000, konutAlan: 3000 };
  const CEVRE_SURUM = 2;
  const bekle = (ms) => new Promise((r) => setTimeout(r, ms));
  function istek(o) {
    return new Promise((res, rej) => GM_xmlhttpRequest({ method: o.method || 'GET', url: o.url, data: o.data, headers: o.headers || {}, timeout: o.timeout || 60000,
      onload: (x) => (x.status >= 200 && x.status < 300 ? res(o.tam ? { text: x.responseText, url: x.finalUrl || o.url } : x.responseText) : rej(new Error(`${new URL(o.url).host}: HTTP ${x.status}`))),
      onerror: (x) => rej(new Error(`${new URL(o.url).host}: bağlantı kurulamadı${x && x.error ? ' (' + x.error + ')' : ''}`)), ontimeout: () => rej(new Error(`${new URL(o.url).host}: zaman aşımı`)) }));
  }
  async function istekTekrar(o, deneme = 1) {
    for (let i = 0; ; i++) { try { return await istek(o); } catch (e) { if (i >= deneme) throw e; await bekle(/429|504/.test(e.message) ? 15000 : 4000); } }
  }
  const onbellek = () => GM_getValue('cevreOnbellek', {});
  function geokodAnahtar(r) { return [r.mah, r.ilce, r.il].map((x) => (x || '').toLocaleLowerCase('tr').replace(/\(.*?\)/g, '').trim()).join('|'); }
  async function geokod(r) {
    const ob = onbellek(), k = 'g:' + geokodAnahtar(r);
    if (ob[k]) return ob[k];
    const temiz = (s) => (s || '').replace(/\(.*?\)/g, '').replace(/\s+(Köyü|Köy|Mahallesi|Mahalle|Mah\.?|Mh\.?|Beldesi|Kasabası)$/i, '').trim();
    const mah = temiz(r.mah), il = temiz(r.il), ilce0 = temiz(r.ilce);
    /* "Merkez" bir yer adı değil: merkez ilçede il adıyla ara */
    const ilce = !ilce0 || /^merkez$/i.test(ilce0) ? '' : ilce0;
    const yer = (...a) => a.filter(Boolean).join(', ');
    const denemeler = [...new Set([mah && yer(mah, ilce, il), mah && ilce && yer(mah, il), mah && yer(mah + (/\s(köyü|mahallesi)$/i.test(r.mah || '') ? '' : ' köyü'), ilce || il), ilce && yer(ilce, il), !ilce && il && il].filter(Boolean))];
    const tum = [];
    for (const q of denemeler) {
      await bekle(1100);
      let j = null;
      try { j = JSON.parse(await istekTekrar({ url: 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=tr&accept-language=tr&q=' + encodeURIComponent(q) }))[0]; }
      catch (e) { sonHata = e.message; }
      if (!j) {
        try { const t2 = await istekTekrar({ url: 'https://photon.komoot.io/api/?limit=3&lat=39&lon=35&q=' + encodeURIComponent(q + ', Türkiye') });
          const f = (JSON.parse(t2).features || []).find((x) => x.properties && x.properties.countrycode === 'TR' && (!il || !x.properties.state || x.properties.state.toLocaleLowerCase('tr').includes(il.toLocaleLowerCase('tr').slice(0, 4))));
          if (f) j = { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }; } catch (e) { sonHata = e.message; }
      }
      tum.push(q);
      if (j) { const v = { lat: +j.lat, lon: +j.lon, kesinlik: mah && q.startsWith(mah) ? 'köy' : 'ilçe' }; const o2 = onbellek(); o2[k] = v; GM_setValue('cevreOnbellek', o2); return v; }
    }
    geokod.son = tum.join(' / ') || '(il, ilçe, köy bilgisi yok)';
    return null;
  }
  /* metre cinsinden mesafe: noktadan doğru parçasına (yerel düzlem yaklaşımı) */
  function mesafeNoktaParca(p, a, b) {
    const R = 6371000, k = Math.cos((p.lat * Math.PI) / 180);
    const X = (q) => ((q.lon - p.lon) * Math.PI / 180) * R * k, Y = (q) => ((q.lat - p.lat) * Math.PI / 180) * R;
    const ax = X(a), ay = Y(a), bx = X(b), by = Y(b), dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + t * dx, ay + t * dy);
  }
  function enYakin(p, geo) {
    if (!geo || !geo.length) return Infinity;
    if (geo.length === 1) return mesafeNoktaParca(p, geo[0], geo[0]);
    let m = Infinity; for (let i = 1; i < geo.length; i++) m = Math.min(m, mesafeNoktaParca(p, geo[i - 1], geo[i])); return m;
  }
  function sinif(t) {
    if (t.natural === 'coastline') return 'deniz';
    if (t.natural === 'water') return 'gol';
    if (t.waterway === 'river') return 'irmak';
    if (t.waterway) return 'dere';
    if (/^(motorway|trunk|primary)$/.test(t.highway || '')) return 'anaYol';
    if (/^(secondary|tertiary)$/.test(t.highway || '')) return 'yol';
    if (/^(town|city)$/.test(t.place || '')) return 'kasaba';
    if (t.place) return 'koy';
    if (t.shop) return 'market';
    if (t.amenity === 'hospital') return 'hastane';
    if (t.power === 'line') return 'elektrik';
    if (t.landuse === 'residential') return 'konutAlan';
    return null;
  }
  async function mesafeler(p) {
    const ob = onbellek(), k = `m${CEVRE_SURUM}:${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
    if (ob[k]) return ob[k];
    const A = (r) => `(around:${r},${p.lat},${p.lon})`, Y = YARICAP;
    const q = `[out:json][timeout:60];(way["natural"="coastline"]${A(Y.deniz)};way["natural"="water"]["water"~"lake|reservoir|lagoon"]${A(Y.gol)};relation["natural"="water"]["water"~"lake|reservoir"]${A(Y.gol)};way["waterway"="river"]${A(Y.irmak)};way["waterway"~"^(stream|canal)$"]${A(Y.dere)};way["highway"~"^(motorway|trunk|primary)$"]${A(Y.anaYol)};way["highway"~"^(secondary|tertiary)$"]${A(Y.yol)};node["place"~"^(village|hamlet|suburb|neighbourhood)$"]${A(Y.koy)};node["place"~"^(town|city)$"]${A(Y.kasaba)};node["shop"~"^(supermarket|convenience)$"]${A(Y.market)};nwr["amenity"="hospital"]${A(Y.hastane)};way["power"="line"]${A(Y.elektrik)};way["landuse"="residential"]${A(Y.konutAlan)};);out geom qt;way["building"](around:500,${p.lat},${p.lon});out count;is_in(${p.lat},${p.lon})->.a;(area.a["boundary"~"^(protected_area|national_park)$"];area.a["leisure"="nature_reserve"];area.a["landuse"~"^(forest|residential|military|farmland|vineyard|orchard|meadow)$"];area.a["natural"="wood"];area.a["military"];);out tags;`;
    await bekle(1500);
    let t = null;
    const sira = iyiOverpass ? [iyiOverpass, ...OVERPASS.filter((u) => u !== iyiOverpass)] : OVERPASS;
    dis: for (const u of sira) {
      for (const yol of ['POST', 'GET']) {
        try {
          t = yol === 'POST'
            ? await istek({ method: 'POST', url: u, data: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 90000 })
            : await istek({ url: u + '?data=' + encodeURIComponent(q), timeout: 90000 });
          if (t && t.trim().startsWith('{')) { if (iyiOverpass !== u) { iyiOverpass = u; GM_setValue('iyiOverpass', u); } break dis; }
          sonHata = `${new URL(u).host}: beklenmeyen yanıt (${t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)})`; t = null;
        } catch (e) { sonHata = e.message; if (/bağlantı kurulamadı/.test(e.message)) break; }
      }
    }
    if (!t) throw new Error(sonHata || 'Overpass yanıt vermedi');
    const j = JSON.parse(t), out = {}, ad = {}, ic = { korumaIc: false, korumaAd: '', ormanIc: false, askeriIc: false, konutIc: false, osmKullanim: '' };
    let bina500 = null;
    for (const el of j.elements || []) {
      const tg = el.tags || {};
      if (el.type === 'count') { bina500 = +(tg.ways || tg.total || 0); continue; }
      if (el.type === 'area') {
        if (/^(protected_area|national_park)$/.test(tg.boundary || '') || tg.leisure === 'nature_reserve') { ic.korumaIc = true; ic.korumaAd = ic.korumaAd || tg.name || tg.protection_title || ''; }
        if (tg.landuse === 'forest' || tg.natural === 'wood') ic.ormanIc = true;
        if (tg.landuse === 'military' || tg.military) ic.askeriIc = true;
        if (tg.landuse === 'residential') ic.konutIc = true;
        if (/^(farmland|vineyard|orchard|meadow)$/.test(tg.landuse || '')) ic.osmKullanim = { farmland: 'tarla', vineyard: 'bağ', orchard: 'bahçe', meadow: 'çayır/otlak' }[tg.landuse];
        continue;
      }
      const s = sinif(tg); if (!s) continue;
      let d = Infinity;
      if (el.type === 'node') d = mesafeNoktaParca(p, el, el);
      else if (el.geometry) d = enYakin(p, el.geometry);
      else if (el.members) { for (const m of el.members) if (m.geometry) d = Math.min(d, enYakin(p, m.geometry)); }
      if (d === Infinity && el.bounds) d = mesafeNoktaParca(p, { lat: (el.bounds.minlat + el.bounds.maxlat) / 2, lon: (el.bounds.minlon + el.bounds.maxlon) / 2 }, { lat: (el.bounds.minlat + el.bounds.maxlat) / 2, lon: (el.bounds.minlon + el.bounds.maxlon) / 2 });
      if (d < (out[s] ?? Infinity)) { out[s] = Math.round(d); if (el.tags && el.tags.name) ad[s] = el.tags.name; }
    }
    for (const s in YARICAP) if (!(s in out)) out[s] = null; /* null: yarıçap içinde yok */
    if (ic.konutIc) out.konutAlan = 0;
    const v = { ...out, ...ic, bina500, adlar: ad };
    const o2 = onbellek(); o2[k] = v; GM_setValue('cevreOnbellek', o2);
    return v;
  }
  async function arazi(p) {
    const ob = onbellek(), k = `r:${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    if (ob[k]) return ob[k];
    const d = 60, dLat = d / 111320, dLon = d / (111320 * Math.cos((p.lat * Math.PI) / 180));
    const pts = [[p.lat, p.lon], [p.lat + dLat, p.lon], [p.lat - dLat, p.lon], [p.lat, p.lon + dLon], [p.lat, p.lon - dLon]];
    await bekle(1100);
    let e;
    try { e = JSON.parse(await istekTekrar({ url: 'https://api.opentopodata.org/v1/srtm30m?locations=' + pts.map((x) => x[0].toFixed(6) + ',' + x[1].toFixed(6)).join('|') })).results.map((x) => x.elevation); }
    catch (er) { sonHata = er.message;
      e = JSON.parse(await istekTekrar({ url: `https://api.open-meteo.com/v1/elevation?latitude=${pts.map((x) => x[0].toFixed(6)).join(',')}&longitude=${pts.map((x) => x[1].toFixed(6)).join(',')}` })).elevation; }
    if (e.some((x) => x == null)) return null;
    const [c, n, s, east, w] = e, gx = (east - w) / (2 * d), gy = (n - s) / (2 * d);
    const egim = Math.round(Math.hypot(gx, gy) * 1000) / 10;
    const yon = (Math.atan2(-gx, -gy) * 180) / Math.PI, Y8 = ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'];
    const v = { rakim: Math.round(c), egim, baki: egim < 2 ? 'Düz' : Y8[Math.round(((yon + 360) % 360) / 45) % 8] };
    const o2 = onbellek(); o2[k] = v; GM_setValue('cevreOnbellek', o2);
    return v;
  }
  /* İklim: Open-Meteo arşivi (ERA5 tabanlı, ~10 km), 2015–2024 günlük veriden 10 yıllık özet */
  async function iklim(p) {
    const ob = onbellek(), k = `i:${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
    if (ob[k]) return ob[k];
    await bekle(800);
    const j = JSON.parse(await istekTekrar({ url: `https://archive-api.open-meteo.com/v1/archive?latitude=${p.lat.toFixed(4)}&longitude=${p.lon.toFixed(4)}&start_date=2015-01-01&end_date=2024-12-31&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,sunshine_duration&timezone=Europe%2FIstanbul`, timeout: 90000 }));
    const d = j.daily; if (!d || !d.time) return null;
    const yil = {};
    d.time.forEach((t, i) => {
      const y = t.slice(0, 4), md = t.slice(5), a = yil[y] || (yil[y] = { gdd: 0, yagis: 0, gunes: 0, sonDon: null, ilkDon: null, n: 0 });
      const mx = d.temperature_2m_max[i], mn = d.temperature_2m_min[i]; if (mx == null || mn == null) return; a.n++;
      if (md >= '04-01' && md <= '10-31') a.gdd += Math.max(0, (mx + mn) / 2 - 10);
      a.yagis += d.precipitation_sum[i] || 0; a.gunes += (d.sunshine_duration[i] || 0) / 3600;
      if (mn <= 0) { if (md < '07-01') a.sonDon = md; else if (!a.ilkDon) a.ilkDon = md; }
    });
    const Y = Object.values(yil).filter((a) => a.n > 350); if (Y.length < 5) return null;
    const ort = (f) => Y.reduce((s, a) => s + f(a), 0) / Y.length;
    const gun = (md) => { if (!md) return null; const [m, dd] = md.split('-').map(Number); return Math.round((Date.UTC(2021, m - 1, dd) - Date.UTC(2021, 0, 1)) / 864e5) + 1; };
    const sd = Y.map((a) => gun(a.sonDon)).filter((x) => x != null), id = Y.map((a) => gun(a.ilkDon)).filter((x) => x != null);
    const v = { yil: Y.length, gdd: Math.round(ort((a) => a.gdd)), yagis: Math.round(ort((a) => a.yagis)), gunes: Math.round(ort((a) => a.gunes)),
      sonDon: sd.length ? Math.round(sd.reduce((s, x) => s + x, 0) / sd.length) : null, sonDonMayis: Y.filter((a) => a.sonDon && a.sonDon >= '05-01').length,
      ilkDon: id.length ? Math.round(id.reduce((s, x) => s + x, 0) / id.length) : null, ilkDonEkimOnce: Y.filter((a) => a.ilkDon && a.ilkDon < '10-15').length, kaynak: 'Open-Meteo arşivi 2015–2024' };
    const o2 = onbellek(); o2[k] = v; GM_setValue('cevreOnbellek', o2);
    return v;
  }
  async function cevreHesapla(rec) {
    let p = rec.lat && rec.lon ? { lat: +rec.lat, lon: +rec.lon, kesinlik: 'ilan' } : await geokod(rec);
    if (!p) return { hata: `konum bulunamadı: ${geokod.son || ''}${sonHata ? ' · ' + sonHata : ''}` };
    let m = null, mHata = '';
    try { m = await mesafeler(p); } catch (e) { mHata = e.message; sonHata = e.message; }
    const a = await arazi(p).catch((e) => { sonHata = e.message; return null; });
    const ik = await iklim(p).catch((e) => { sonHata = e.message; return null; });
    return { v: CEVRE_SURUM, t: today(), lat: p.lat, lon: p.lon, kesinlik: p.kesinlik, ...(m || {}), ...(a || {}), ...(ik ? { iklim: ik } : {}), ...(m ? {} : { mesafeHata: mHata || 'mesafe servisi yanıt vermedi' }) };
  }
  async function baglantiTesti() {
    const testler = [
      ['Konum (Nominatim)', 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=tr&q=' + encodeURIComponent('Ürgüp, Nevşehir')],
      ['Konum yedek (Photon)', 'https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent('Ürgüp Nevşehir Türkiye')],
      ['Mesafe (Overpass)', 'https://overpass-api.de/api/interpreter?data=' + encodeURIComponent('[out:json];node["place"="town"](around:2000,38.63,34.91);out 1;')],
      ...OVERPASS.slice(1).map((u) => [`Mesafe yedek (${new URL(u).host.split('.').slice(-2, -1)[0]})`, u + '?data=' + encodeURIComponent('[out:json];node["place"="town"](around:2000,38.63,34.91);out 1;')]),
      ['Rakım (OpenTopoData)', 'https://api.opentopodata.org/v1/srtm30m?locations=38.63,34.91'],
      ['Rakım yedek (Open-Meteo)', 'https://api.open-meteo.com/v1/elevation?latitude=38.63&longitude=34.91'],
      ['İklim (Open-Meteo arşivi)', 'https://archive-api.open-meteo.com/v1/archive?latitude=38.63&longitude=34.91&start_date=2024-01-01&end_date=2024-01-02&daily=temperature_2m_min'],
    ];
    toast('Bağlantı testi yapılıyor…', 30000);
    const sonuc = [];
    for (const [ad, url] of testler) { try { const t = await istek({ url, timeout: 20000 }); const ok = t.trim().startsWith('{') || t.trim().startsWith('['); sonuc.push(`${ok ? '✅' : '⚠️'} ${ad}${ok ? '' : ': ' + t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70)}`); } catch (e) { sonuc.push(`❌ ${ad}: ${e.message.replace(/^[^:]+:\s*/, '')}`); } }
    const m = document.createElement('div'); m.id = 'ar-menu';
    m.innerHTML = '<div class="info">Bağlantı testi sonucu (bu ekranın görüntüsünü Claude\'a gönderebilirsin)</div>';
    for (const s of sonuc) { const x = document.createElement('div'); x.style.cssText = 'padding:8px 12px;font-size:14px'; x.textContent = s; m.appendChild(x); }
    const k = document.createElement('button'); k.textContent = 'Kapat'; k.onclick = () => m.remove(); m.appendChild(k);
    document.getElementById('ar-menu')?.remove(); document.body.appendChild(m); toast('Test bitti', 1500);
  }
  let cevreCalisiyor = false;
  async function cevreKuyruk(sadece, bildir, sessiz) {
    const B = bildir || toast;
    if (cevreCalisiyor) { B('Hesaplama zaten sürüyor.'); return; }
    const d = db(), list = Object.values(d).filter((r) => (sadece ? sadece.includes(r.kaynak + ':' + r.no) : true) && (!r.cevre || r.cevre.hata || r.cevre.mesafeHata || (r.cevre.v || 1) < CEVRE_SURUM) && r.m2 > 0 && (r.lat || r.ilce));
    if (!list.length) { if (!sadece && !sessiz) B('Tüm kayıtların çevre bilgisi hesaplanmış.'); return; }
    cevreCalisiyor = true; let ok = 0, hata = 0, kismi = 0;
    for (const [i, r] of list.entries()) {
      if (!sadece) B(`Çevre bilgisi: ${i + 1}/${list.length} · sayfayı kapatma`, 60000);
      try { const c = await cevreHesapla(r); const d2 = db(), k = r.kaynak + ':' + r.no; if (d2[k]) { d2[k].cevre = c; if (!d2[k].lat && c.lat) { d2[k].lat = c.lat; d2[k].lon = c.lon; } d2[k].guncel = now(); saveDb(d2); } c.hata ? hata++ : c.mesafeHata ? kismi++ : ok++;
        if (ok === 0 && kismi >= 3 && i === 2) B(`Mesafe servisine ulaşılamıyor (${sonHata}). Konum ve rakım kaydediliyor; mesafeleri sonra tekrar dene.`, 8000); }
      catch (e) { hata++; sonHata = e.message; if (/429/.test(e.message)) { B('Harita servisi yoğun; 1 dakika bekleniyor…', 60000); await bekle(60000); }
        if (ok === 0 && hata >= 3) { B(`İlk 3 ilan da başarısız oldu, durduruldu. Sebep: ${sonHata}. Menüden “Bağlantı testi”ni çalıştırıp sonucu Claude'a yaz.`, 15000); cevreCalisiyor = false; return; } }
    }
    cevreCalisiyor = false;
    B(`Çevre bilgisi: ${ok} tam${kismi ? `, ${kismi} mesafesiz (sadece konum+rakım)` : ''}${hata ? `, ${hata} başarısız` : ''}${hata || kismi ? ` · son hata: ${sonHata}` : ''}. Panele aktarmayı unutma.`, hata || kismi ? 12000 : 6000);
  }

  /* ---------- arka plan: sayfa indirme, tüm sayfalar, eksik tamamlama, arama takibi ---------- */
  const BEKLE_SITE = { sahibinden: [4500, 7500], emlakjet: [1200, 2200], hepsiemlak: [2000, 3500] };
  const rastgele = ([a, b]) => a + Math.random() * (b - a);
  class Engel extends Error {}
  async function sayfaGetir(url) {
    const site = siteOf(new URL(url).host);
    await bekle(rastgele(BEKLE_SITE[site] || [1500, 2500]));
    const cvp = await istek({ url, tam: true, timeout: 45000, headers: { Accept: 'text/html,application/xhtml+xml' } }), t = cvp.text;
    const doc = new DOMParser().parseFromString(t, 'text/html'); doc._son = cvp.url;
    if (/just a moment|attention required|captcha|robot|güvenlik doğrulaması|olağandışı|erişiminiz engellen/i.test(doc.title || '') || /cf-challenge|g-recaptcha|px-captcha|challenge-platform/.test(t.slice(0, 300000))) {
      GM_setValue('sonBasarisiz', { url, t: now(), neden: 'doğrulama', html: t.slice(0, 400000) });
      throw new Engel(`${site} robot doğrulaması istedi. Siteyi Firefox'ta açıp doğrulamayı geç, sonra tekrar dene.`);
    }
    return doc;
  }
  function sonrakiSayfa(doc, url) {
    const u = new URL(url);
    const l = doc.querySelector('link[rel=next]') || doc.querySelector('a[rel=next]') ||
      [...doc.querySelectorAll('a[href]')].find((a) => /^(sonraki|ileri|›|»)$/i.test(T(a)) || /sonraki|next/i.test((a.getAttribute('aria-label') || '') + ' ' + (a.getAttribute('title') || '')));
    const h = l && l.getAttribute('href');
    return h && !/^(javascript|#)/i.test(h) ? new URL(h, u.origin).href : null;
  }
  function sahibindenUrl(url) { const u = new URL(url); u.hash = ''; if (!u.searchParams.get('pagingSize')) u.searchParams.set('pagingSize', '50'); return u.href; }
  /** Bir aramanın sayfalarını sırayla indirip okur. tamam: son sayfaya kadar gidildi mi */
  async function listeTara(url, { maxSayfa = 10, ilk = null, ilerleme } = {}) {
    const site = siteOf(new URL(url).host);
    if (site === 'sahibinden') url = sahibindenUrl(url);
    const hepsi = new Map(); let u = url, sayfa = 0, tamam = false;
    while (u && sayfa < maxSayfa) {
      const doc = sayfa === 0 && ilk ? ilk : await sayfaGetir(u);
      const kartlar = belgeIle(doc, u, () => P[site].kartlar());
      let yeni = 0; for (const k of kartlar) if (!hepsi.has(k.r.no)) { hepsi.set(k.r.no, k.r); yeni++; }
      sayfa++; if (ilerleme) ilerleme(sayfa, hepsi.size);
      if (!kartlar.length || !yeni) { tamam = true; break; }
      let n = sonrakiSayfa(doc, u);
      if (!n && site === 'sahibinden') { const x = new URL(u), size = +(x.searchParams.get('pagingSize') || 20); if (kartlar.length >= size) { x.searchParams.set('pagingOffset', String(+(x.searchParams.get('pagingOffset') || 0) + size)); n = x.href; } }
      if (!n || n === u) { tamam = true; break; }
      u = n;
    }
    return { kayitlar: [...hepsi.values()], tamam, sayfa };
  }
  const eksikSay = () => Object.values(db()).filter((r) => r.eksik && r.aktif !== false).length;
  /** m²'si listede olmayan ilanların detay sayfalarını indirip tamamlar */
  async function eksikTamamla({ limit = 40, ilerleme } = {}) {
    const list = Object.values(db()).filter((r) => r.eksik && r.url && r.aktif !== false).slice(0, limit);
    let ok = 0, hata = 0, kalkan = 0;
    for (const [i, r] of list.entries()) {
      if (ilerleme) ilerleme(i + 1, list.length);
      try {
        const doc = await sayfaGetir(r.url), site = siteOf(new URL(r.url).host), k = r.kaynak + ':' + r.no;
        if (belgeIle(doc, r.url, () => P[site].kaldirildi())) { const d2 = db(); if (d2[k]) { d2[k].aktif = false; d2[k].kalkis = 'yayından kalktı'; d2[k].guncel = now(); saveDb(d2); } kalkan++; continue; }
        const det = belgeIle(doc, r.url, () => P[site].detay());
        det.no = r.no; det.kaynak = r.kaynak; det.url = r.url;
        if (det.m2 > 0 && det.fiyat > 0) { upsert([det]); ok++; }
        else { hata++; GM_setValue('sonBasarisiz', { url: r.url, t: now(), neden: 'okunamadı', bulunan: belgeIle(doc, r.url, () => etiketler()), html: doc.documentElement.outerHTML.slice(0, 400000) }); }
      } catch (e) { if (e instanceof Engel) throw e; hata++; sonHata = e.message; }
    }
    return { ok, hata, kalkan, kalan: eksikSay() };
  }
  const takipler = () => GM_getValue('takip', []);
  function takipEkle(url, ad) {
    const t = takipler(), u = url.split('#')[0];
    if (t.some((x) => x.url === u)) return false;
    t.push({ url: u, site: siteOf(new URL(u).host), ad: ad || u, eklendi: today(), son: null, nolar: [] }); GM_setValue('takip', t); return true;
  }
  let takipCalisiyor = false;
  async function takipGuncelle(bildir) {
    if (takipCalisiyor) { bildir('Güncelleme zaten sürüyor.'); return null; }
    const t = takipler();
    if (!t.length) { bildir('Takip edilen arama yok. Bir arama sonuç sayfasında ⋯ → “⭐ Bu aramayı takip et”.'); return null; }
    takipCalisiyor = true; const ozet = [];
    try {
      for (const [i, a] of t.entries()) {
        try {
          const { kayitlar, tamam, sayfa } = await listeTara(a.url, { maxSayfa: a.site === 'sahibinden' ? 6 : 10, ilerleme: (s, n) => bildir(`Arama ${i + 1}/${t.length} · ${a.ad}: ${s}. sayfa, ${n} ilan`) });
          const s = upsert(kayitlar), simdi = new Set(kayitlar.map((r) => r.no));
          const cikan = tamam && kayitlar.length ? (a.nolar || []).filter((n) => !simdi.has(n)) : [];
          if (cikan.length) { const d = db(); for (const n of cikan) { const k = a.site + ':' + n; if (d[k] && d[k].aktif !== false) { d[k].aktif = false; d[k].kalkis = 'aramadan çıktı'; d[k].guncel = now(); } } saveDb(d); }
          a.nolar = [...new Set([...(tamam ? [] : a.nolar || []), ...simdi])]; a.son = now(); a.sonSayi = kayitlar.length;
          ozet.push(`${a.ad}: ${kayitlar.length} ilan${tamam ? '' : ` (ilk ${sayfa} sayfa)`}, ${s.yeni} yeni${s.dusen ? `, ${s.dusen} fiyatı düştü` : ''}${cikan.length ? `, ${cikan.length} aramadan çıktı` : ''}`);
        } catch (e) { ozet.push(`${a.ad}: ${e.message}`); if (e instanceof Engel) break; }
      }
      GM_setValue('takip', t);
      if (eksikSay()) {
        try { const r = await eksikTamamla({ ilerleme: (i, n) => bildir(`Eksik m² ve parsel bilgisi: ${i}/${n}`) }); ozet.push(`Detaydan tamamlanan: ${r.ok}${r.kalkan ? `, yayından kalkan ${r.kalkan}` : ''}${r.hata ? `, okunamayan ${r.hata}` : ''}${r.kalan ? ` · ${r.kalan} tanesi sonraki güncellemede` : ''}`); }
        catch (e) { ozet.push(e.message); }
      }
      takipCalisiyor = false;
      await cevreKuyruk(null, bildir, true);
    } finally { takipCalisiyor = false; }
    return ozet;
  }
  function sonucGoster(baslik, satirlar) {
    document.getElementById('ar-menu')?.remove();
    const m = document.createElement('div'); m.id = 'ar-menu';
    m.innerHTML = `<div class="info"></div>`; m.firstChild.textContent = baslik;
    for (const s of satirlar) { const x = document.createElement('div'); x.style.cssText = 'padding:8px 12px;font-size:14px;border-bottom:1px solid #eef2ef'; x.textContent = s; m.appendChild(x); }
    const k = document.createElement('button'); k.textContent = 'Kapat'; k.onclick = () => m.remove(); m.appendChild(k);
    document.body.appendChild(m);
  }
  async function siteTakipGuncelle() {
    const bildir = (s) => toast(s + ' · sayfayı kapatma', 120000);
    const oz = await takipGuncelle(bildir);
    if (oz) { toast('Güncelleme bitti', 1500); sonucGoster('Takip edilen aramalar güncellendi', [...oz, 'Panele aktarmak için ⋯ → “📤 Panele gönder”.']); sonUrl = ''; calis(); }
  }
  async function tumSayfalar() {
    const bildir = (s) => toast(s + ' · sayfayı kapatma', 120000);
    try {
      const { kayitlar, tamam, sayfa } = await listeTara(location.href, { maxSayfa: SITE === 'sahibinden' ? 10 : 20, ilk: SITE === 'sahibinden' && !/pagingSize=50/.test(location.search) ? null : document, ilerleme: (s, n) => bildir(`${s}. sayfa okundu, ${n} ilan`) });
      const s = upsert(kayitlar), ek = kayitlar.filter((r) => !(r.m2 > 0)).length;
      const sat = [`${sayfa} sayfadan ${kayitlar.length} ilan okundu${tamam ? '' : ' (sınıra ulaşıldı)'}`, `${s.yeni} yeni, ${s.degisen} fiyatı değişen`];
      if (ek) { sat.push(`${ek} ilanın m² bilgisi detaydan tamamlanıyor…`); sonucGoster('Tüm sayfalar kaydedildi', sat); const r = await eksikTamamla({ ilerleme: (i, n) => bildir(`Eksik bilgiler: ${i}/${n}`) }); sat.push(`Tamamlanan: ${r.ok}${r.hata ? `, okunamayan: ${r.hata}` : ''}${r.kalan ? `, kalan: ${r.kalan} (⋯ → “Eksik bilgileri tamamla”)` : ''}`); }
      toast('Bitti', 1500); sonucGoster('Tüm sayfalar kaydedildi', sat); sonUrl = ''; calis();
    } catch (e) { toast(e.message, 12000); }
  }
  function takipListesi() {
    document.getElementById('ar-menu')?.remove();
    const t = takipler(), m = document.createElement('div'); m.id = 'ar-menu';
    m.innerHTML = `<div class="info">Takip edilen aramalar (${t.length})</div>`;
    if (!t.length) { const x = document.createElement('div'); x.style.cssText = 'padding:10px 12px;font-size:14px'; x.textContent = 'Henüz yok. Bir arama sonuç sayfasında ⋯ → “⭐ Bu aramayı takip et”.'; m.appendChild(x); }
    t.forEach((a, i) => {
      const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;align-items:center;padding:6px 8px;border-bottom:1px solid #eef2ef';
      const tx = document.createElement('div'); tx.style.cssText = 'flex:1;font-size:14px;min-width:0'; tx.textContent = `${a.ad} · ${a.site}${a.son ? ` · son: ${a.son.slice(0, 10)}, ${a.sonSayi} ilan` : ' · henüz güncellenmedi'}`;
      const sil = document.createElement('button'); sil.textContent = 'Sil'; sil.style.cssText = 'width:auto;flex:none;color:#b42318';
      sil.onclick = () => { const t2 = takipler(); t2.splice(i, 1); GM_setValue('takip', t2); takipListesi(); };
      row.append(tx, sil); m.appendChild(row);
    });
    const k = document.createElement('button'); k.textContent = 'Kapat'; k.onclick = () => m.remove(); m.appendChild(k);
    document.body.appendChild(m);
  }

  /* ---------- arayüz ---------- */
  const css = `
  #ar-fab{align-items:center;position:fixed;right:12px;bottom:calc(14px + env(safe-area-inset-bottom));z-index:2147483646;display:flex;gap:6px;font:600 15px/1.2 system-ui,sans-serif}
  #ar-fab button{all:unset;box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;margin:0!important;text-align:center!important;line-height:1!important;letter-spacing:normal!important;text-indent:0!important;font:600 15px/1 system-ui,sans-serif!important;white-space:nowrap!important;cursor:pointer;-webkit-tap-highlight-color:transparent;height:48px;border:0;border-radius:14px;padding:0 16px;background:#12352c;color:#eaf3ef;box-shadow:0 4px 16px rgba(0,0,0,.25)}
  #ar-fab button.alt{background:#f5c400;color:#1a1400;width:48px;padding:0;font-size:24px!important;font-weight:800!important}
  #ar-fab button.tut{width:32px;padding:0;background:#4b6b60;color:#fff;font-size:20px!important;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
  #ar-fab.mini button.ana{display:none}
  #ar-fab.surukle{opacity:.75}
  #ar-fab.surukle button.tut{cursor:grabbing}
  #ar-menu{position:fixed;right:12px;bottom:calc(72px + env(safe-area-inset-bottom));max-height:70vh;overflow:auto;z-index:2147483646;background:#fff;color:#10231d;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.3);padding:6px;min-width:250px;font:15px/1.3 system-ui,sans-serif}
  #ar-menu button{all:unset;box-sizing:border-box;cursor:pointer;display:block;width:100%;text-align:left;border:0;background:none;padding:12px;border-radius:10px;font:inherit;color:inherit}
  #ar-menu button:active{background:#eef2ef}
  #ar-menu .info{padding:8px 12px;font-size:13px;color:#5b6f68;border-bottom:1px solid #e3e9e5;margin-bottom:4px}
  #ar-toast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(76px + env(safe-area-inset-bottom));z-index:2147483647;background:#12352c;color:#eaf3ef;padding:10px 14px;border-radius:12px;font:14px/1.35 system-ui,sans-serif;max-width:88vw;box-shadow:0 4px 16px rgba(0,0,0,.25)}
  .ar-rozet{display:inline-block;margin:4px 0;padding:3px 9px;border-radius:9px;font:600 12.5px/1.4 system-ui,sans-serif;background:#fff6cc;color:#6b5300}
  .ar-rozet.dus{background:#e7f6ec;color:#15803d}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  function toast(msg, ms = 3200) { let t = document.getElementById('ar-toast'); if (!t) { t = document.createElement('div'); t.id = 'ar-toast'; document.body.appendChild(t); } t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), ms); }
  const kisa = (n) => (n >= 1e6 ? (n / 1e6).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' M ₺' : Math.round(n / 1e3) + ' B ₺');

  function rozet(rec) {
    if (!rec) return null;
    const s = document.createElement('div'); const h = rec.hist || [];
    const ilk = h[0], son = h[h.length - 1];
    if (h.length > 1 && son.fiyat < ilk.fiyat) { s.className = 'ar-rozet dus'; s.textContent = `Arsa Radarı: ${ilk.t} tarihinde ${kisa(ilk.fiyat)} idi (↓ %${((1 - son.fiyat / ilk.fiyat) * 100).toFixed(1)})`; }
    else { s.className = 'ar-rozet'; s.textContent = `Arsa Radarı: kayıtlı · ilk görülme ${rec.ilk}${h.length > 1 ? ` · ${h.length} fiyat kaydı` : ''}`; }
    return s;
  }

  function aktarimListesi(hepsi) {
    const d = db(), son = meta().sonAktarim;
    return Object.values(d).filter((r) => r.m2 > 0 && (hepsi || !son || (r.guncel || '') > son));
  }
  function panelePaket(list) { return JSON.stringify({ uygulama: 'Arsa Radarı Toplayıcı', surum: SURUM, tarih: today(), ilanlar: list.map(({ guncel, ...r }) => r) }); }
  function kopyala(hepsi) {
    const list = aktarimListesi(hepsi);
    if (!list.length) { toast('Son aktarımdan beri yeni veya değişen ilan yok. Hepsini göndermek için menüden “Tümünü kopyala”yı seç.'); return; }
    GM_setClipboard(panelePaket(list), 'text');
    GM_setValue(META, { ...meta(), sonAktarim: now() });
    toast(`${list.length} ilan panoya kopyalandı. Panelde Veri → “Yapıştırılanı içe aktar”.`, 5000);
  }
  function hataKaydi() {
    const e = etiketler();
    const ozet = { arac: 'Arsa Radarı Toplayıcı ' + SURUM, site: SITE, url: location.href, baslik: document.title, tarih: now(),
      detayMi: P[SITE].detayMi(), bulunanEtiketler: e, ayrisan: P[SITE].detayMi() ? P[SITE].detay() : P[SITE].kartlar().slice(0, 5).map((x) => x.r),
      html: document.documentElement.outerHTML, sonBasarisizArkaPlanSayfasi: GM_getValue('sonBasarisiz', null) };
    const blob = new Blob([JSON.stringify(ozet, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `arsa-radar-hata-${SITE}-${Date.now()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    toast('Hata kaydı indirildi. Dosyayı Claude\'a gönderebilirsin.', 5000);
  }

  function menuAc() {
    const old = document.getElementById('ar-menu'); if (old) { old.remove(); return; }
    const d = db(), n = Object.keys(d).length, bekleyen = aktarimListesi(false).length;
    const m = document.createElement('div'); m.id = 'ar-menu';
    m.innerHTML = `<div class="info">Arsa Radarı ${SURUM} · ${n} kayıtlı ilan · ${bekleyen} aktarılmayı bekliyor</div>`;
    const btn = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = () => { m.remove(); fn(); }; m.appendChild(b); };
    btn('📤 Panele gönder (paneli açar)', () => { window.open(PANEL_URL, '_blank'); });
    if (P[SITE].detayMi() && !P[SITE].kaldirildi()) btn('🏷️ Bu ilanı değerle', () => {
      const r = P[SITE].detay();
      if (r.fiyat > 0 && r.m2 > 0) { upsert([r]); sonUrl = ''; calis(); }
      window.open(PANEL_URL + '#degerle=' + encodeURIComponent(location.origin + location.pathname), '_blank');
    });
    const listeMi = !P[SITE].detayMi() && P[SITE].kartlar().length > 0, tk = takipler(), takipte = tk.some((x) => x.url === location.href.split('#')[0]);
    if (listeMi) {
      btn('📄 Bu aramanın tüm sayfalarını kaydet', tumSayfalar);
      btn(takipte ? '⭐ Bu arama takipte' : '⭐ Bu aramayı takip et', () => {
        if (takipte) { takipListesi(); return; }
        const ad = (window.prompt('Bu aramaya bir ad ver (örnek: Avanos tarlalar):', T(document.querySelector('h1')) || document.title.split('|')[0].trim()) || '').trim();
        if (!ad) return; takipEkle(location.href, ad); toast(`“${ad}” takibe alındı. ⋯ → “🔄 Takip edilen aramaları güncelle” ile güncellenir.`, 6000);
      });
    }
    btn(`🔄 Takip edilen aramaları güncelle (${tk.length})`, siteTakipGuncelle);
    const ek = eksikSay(); if (ek) btn(`🧩 Eksik bilgileri tamamla (${ek})`, async () => { try { const r = await eksikTamamla({ ilerleme: (i, n) => toast(`Eksik bilgiler: ${i}/${n} · sayfayı kapatma`, 120000) }); toast(`${r.ok} tamamlandı${r.hata ? `, ${r.hata} okunamadı` : ''}${r.kalan ? `, ${r.kalan} kaldı` : ''}`, 8000); sonUrl = ''; calis(); } catch (e) { toast(e.message, 12000); } });
    btn('⭐ Takip listesi', takipListesi);
    btn('📋 Yeni/değişenleri panele kopyala', () => kopyala(false));
    btn('📋 Tümünü kopyala', () => kopyala(true));
    const bek = Object.values(d).filter((r) => !r.cevre || r.cevre.hata).length;
    btn(`📍 Konum ve mesafeleri hesapla${bek ? ` (${bek} bekliyor)` : ''}`, () => cevreKuyruk());
    btn('🔌 Bağlantı testi', baglantiTesti);
    btn('🐞 Bu sayfanın hata kaydını indir', hataKaydi);
    btn('↘️ Butonları varsayılan yerine al', () => { GM_setValue('fabKonum', null); GM_setValue('fabMini', false); const f = document.getElementById('ar-fab'); if (f) { f.classList.remove('mini'); fabKonum(f); } toast('Butonlar sağ alta alındı'); });
    btn('🗑️ Toplayıcıdaki kayıtları temizle', () => { m.remove(); const ok = document.createElement('div'); ok.id = 'ar-menu';
      ok.innerHTML = `<div class="info">${n} kayıt silinecek. Panele aktarılmış olanlar panelde kalır.</div>`;
      const y = document.createElement('button'); y.textContent = 'Evet, temizle'; y.onclick = () => { saveDb({}); GM_setValue(META, { sonAktarim: null }); ok.remove(); toast('Toplayıcı temizlendi'); };
      const h = document.createElement('button'); h.textContent = 'Vazgeç'; h.onclick = () => ok.remove();
      ok.append(y, h); document.body.appendChild(ok); });
    document.body.appendChild(m);
  }

  /* Butonlar: ⠿ tutamağından sürüklenir (konum hatırlanır); tutamağa dokununca küçülür/büyür. */
  function fabKonum(f) {
    const k = GM_getValue('fabKonum', null);
    if (!k) { f.style.left = f.style.top = ''; f.style.right = ''; f.style.bottom = ''; return; }
    const r = f.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    const x = Math.min(Math.max(4, k.fx * W), Math.max(4, W - r.width - 4)), y = Math.min(Math.max(4, k.fy * H), Math.max(4, H - r.height - 4));
    f.style.left = x + 'px'; f.style.top = y + 'px'; f.style.right = 'auto'; f.style.bottom = 'auto';
  }
  function tutamak(f) {
    const t = document.createElement('button'); t.type = 'button'; t.className = 'tut'; t.textContent = '⠿';
    t.setAttribute('aria-label', 'Taşı (sürükle) · küçült/büyüt (dokun)'); t.title = 'Sürükle: taşı · Dokun: küçült/büyüt';
    let bas = null;
    t.addEventListener('pointerdown', (e) => { const r = f.getBoundingClientRect(); bas = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, oynadi: false }; try { t.setPointerCapture(e.pointerId); } catch (_) {} e.preventDefault(); });
    t.addEventListener('pointermove', (e) => {
      if (!bas) return; const dx = e.clientX - bas.x, dy = e.clientY - bas.y;
      if (!bas.oynadi && Math.hypot(dx, dy) < 6) return;
      bas.oynadi = true; f.classList.add('surukle'); document.getElementById('ar-menu')?.remove();
      const r = f.getBoundingClientRect();
      const x = Math.min(Math.max(4, bas.l + dx), innerWidth - r.width - 4), y = Math.min(Math.max(4, bas.t + dy), innerHeight - r.height - 4);
      f.style.left = x + 'px'; f.style.top = y + 'px'; f.style.right = 'auto'; f.style.bottom = 'auto';
    });
    const bitir = () => {
      if (!bas) return; f.classList.remove('surukle');
      if (bas.oynadi) { const r = f.getBoundingClientRect(); GM_setValue('fabKonum', { fx: r.left / innerWidth, fy: r.top / innerHeight }); }
      else { const mini = !f.classList.contains('mini'); f.classList.toggle('mini', mini); GM_setValue('fabMini', mini); fabKonum(f); }
      bas = null;
    };
    t.addEventListener('pointerup', bitir); t.addEventListener('pointercancel', bitir);
    return t;
  }
  function menuYerlestir(m) {
    const f = document.getElementById('ar-fab'); if (!f || !m) return;
    const r = f.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    m.style.left = m.style.right = m.style.top = m.style.bottom = 'auto';
    if (r.top + r.height / 2 > H / 2) { m.style.bottom = (H - r.top + 8) + 'px'; m.style.maxHeight = Math.max(160, r.top - 16) + 'px'; }
    else { m.style.top = (r.bottom + 8) + 'px'; m.style.maxHeight = Math.max(160, H - r.bottom - 16) + 'px'; }
    if (r.left + r.width / 2 > W / 2) m.style.right = Math.max(4, W - r.right) + 'px'; else m.style.left = Math.max(4, r.left) + 'px';
  }
  new MutationObserver((ms) => { for (const x of ms) for (const n of x.addedNodes) if (n.id === 'ar-menu') menuYerlestir(n); }).observe(document.body, { childList: true });
  addEventListener('resize', () => { const f = document.getElementById('ar-fab'); if (f) fabKonum(f); });

  function fab(label, onClick) {
    let f = document.getElementById('ar-fab'), yeni = false;
    if (!f) { f = document.createElement('div'); f.id = 'ar-fab'; document.body.appendChild(f); yeni = true; f.classList.toggle('mini', !!GM_getValue('fabMini', false)); }
    f.innerHTML = '';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ana'; b.textContent = label; b.onclick = onClick;
    const m = document.createElement('button'); m.type = 'button'; m.className = 'alt'; m.textContent = '⋯'; m.setAttribute('aria-label', 'Arsa Radarı menüsü'); m.onclick = menuAc;
    f.append(tutamak(f), b, m);
    fabKonum(f);
    if (yeni && !GM_getValue('fabIpucu', false)) { GM_setValue('fabIpucu', true); toast('İpucu: ⠿ tutamağından sürükleyip butonları taşıyabilir, dokunarak küçültebilirsin.', 6000); }
  }

  /* ---------- sayfaya göre çalıştır ---------- */
  let sonUrl = '';
  function calis() {
    if (location.href === sonUrl) return; sonUrl = location.href;
    document.querySelectorAll('.ar-rozet').forEach((x) => x.remove());
    const p = P[SITE];
    if (p.detayMi()) {
      const no = (location.pathname.match(/-(\d+)(\/detay)?\/?$/) || location.pathname.match(/\/(\d+-\d+)\/?$/) || [])[1];
      if (p.kaldirildi()) {
        if (no && pasifYap(no)) toast('Bu ilan yayından kalkmış; kayıt “yayında değil” olarak işaretlendi.');
        fab('İlan yayında değil', () => toast('Bu ilan yayından kaldırılmış.'));
        return;
      }
      const rec = no ? db()[SITE + ':' + no] : null;
      const h1 = document.querySelector('h1'); const rz = rozet(rec); if (h1 && rz) h1.insertAdjacentElement('afterend', rz);
      fab(rec ? '📥 Güncelle' : '📥 Kaydet', () => {
        const r = p.detay();
        if (!r.fiyat || !r.m2) { toast('Fiyat veya m² okunamadı. Menüden “hata kaydı”nı indirip Claude\'a gönder.', 5000); return; }
        const s = upsert([r]);
        toast(s.yeni ? `Kaydedildi: ${kisa(r.fiyat)} · ${r.m2.toLocaleString('tr-TR')} m²${r.ada ? ` · Ada ${r.ada}/${r.parsel}` : ''}` : s.degisen ? `Güncellendi${s.dusen ? ' · fiyat düşmüş!' : ''}` : 'Bilgiler güncellendi');
        sonUrl = ''; calis();
        cevreKuyruk([r.kaynak + ':' + r.no]).then(() => { const x = db()[r.kaynak + ':' + r.no]; if (x && x.cevre && !x.cevre.hata) toast(`Çevre: ${x.cevre.rakim ? x.cevre.rakim + ' m rakım · ' : ''}${x.cevre.koy != null ? 'köy ' + (x.cevre.koy / 1000).toFixed(1) + ' km' : ''}${x.cevre.irmak != null ? ' · ırmak ' + (x.cevre.irmak / 1000).toFixed(1) + ' km' : ''}`, 4500); });
      });
      return;
    }
    const tum = p.kartlar(), kartlar = tum.filter((k) => k.r.m2 > 0), eksik = tum.length - kartlar.length;
    const d = db();
    for (const k of tum) { if (!k.el) continue; const rz = rozet(d[k.r.kaynak + ':' + k.r.no]); if (rz) { const h = k.el.querySelector('h2,h3,.item-title') || k.el.firstElementChild; (h || k.el).insertAdjacentElement('afterend', rz); } }
    if (tum.length) {
      fab(`📥 ${tum.length} ilanı kaydet`, async () => {
        const s = upsert(tum.map((k) => k.r)); sonUrl = ''; calis();
        if (!eksik) { toast(`${s.yeni} yeni, ${s.degisen} fiyatı değişen${s.dusen ? `, ${s.dusen} düşen` : ''} ilan kaydedildi.`); return; }
        toast(`${tum.length} ilan kaydedildi. ${eksik} ilanın m² bilgisi detaydan tamamlanıyor…`, 5000);
        try { const r = await eksikTamamla({ ilerleme: (i, n) => toast(`m² tamamlanıyor: ${i}/${n} · sayfayı kapatma`, 120000) }); toast(`Tamamlandı: ${r.ok}${r.hata ? `, okunamayan ${r.hata}` : ''}${r.kalkan ? `, yayından kalkmış ${r.kalkan}` : ''}.`, 8000); sonUrl = ''; calis(); }
        catch (e) { toast(e.message, 12000); }
      });
    } else {
      fab('Arsa Radarı', menuAc);
    }
  }
  /* ---------- panel sayfası: bekleyen ilanları aktar, panelden gelen güncelleme isteğini çalıştır ---------- */
  function panelModu() {
    const kok = document.documentElement;
    kok.dataset.arToplayici = SURUM; kok.dataset.arTakip = String(takipler().length);
    const bildir = (m) => document.dispatchEvent(new CustomEvent('arsa-radar-durum', { detail: String(m) }));
    const gonder = () => {
      const list = aktarimListesi(false); if (!list.length) return;
      const once = kok.dataset.arAlindi || '';
      document.dispatchEvent(new CustomEvent('arsa-radar-ice-aktar', { detail: panelePaket(list) }));
      setTimeout(() => { if ((kok.dataset.arAlindi || '') !== once) GM_setValue(META, { ...meta(), sonAktarim: now() }); }, 1500);
    };
    let n = 0;
    const t = setInterval(() => { if (kok.dataset.arReady === '1') { clearInterval(t); gonder(); } else if (++n > 80) clearInterval(t); }, 250);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && kok.dataset.arReady === '1') gonder(); });
    document.addEventListener('arsa-radar-ilan-getir', async (e) => {
      const url = String(e.detail || '');
      const cevap = (o) => document.dispatchEvent(new CustomEvent('arsa-radar-ilan-geldi', { detail: JSON.stringify(o) }));
      try {
        bildir('İlan okunuyor…');
        /* adresin içinde (yönlendirme parametresi dahil) bir Sahibinden ilan yolu varsa doğrudan onu kullan */
        const gomulu = (s) => { let t = String(s || ''); for (let i = 0; i < 3; i++) { try { t = decodeURIComponent(t); } catch (e) { break; } }
          const m = t.match(/\/ilan\/([a-z0-9.\-]+?-\d{6,})\/detay/i); return m ? 'https://www.sahibinden.com/ilan/' + m[1] + '/detay' : null; };
        let u = new URL(gomulu(url) || url), doc;
        try { doc = await sayfaGetir(u.href); }
        catch (er) { const g = gomulu(er.message); if (!g) throw er; u = new URL(g); doc = await sayfaGetir(g); }
        /* kısa link (shbd.io, sahibinden.com/s/…): yönlendirmenin sonundaki adresi kullan */
        const ilanMi = (x) => /\/ilan\/.+(\/detay|-\d+)\/?$|\/\d+-\d+\/?$|emlakjet\.com\/ilan\/\d{6,}\/?$/.test(new URL(x).host + new URL(x).pathname) && P[siteOf(new URL(x).host)];
        let son = doc._son || u.href;
        if (!ilanMi(son)) {
          const aday = doc.querySelector('link[rel=canonical]')?.href || doc.querySelector('meta[property="og:url"]')?.content ||
            (doc.documentElement.outerHTML.match(/https?:\/\/www\.(?:sahibinden|emlakjet|hepsiemlak)\.com\/[^"'\s<>]+/g) || []).find((x) => { try { return ilanMi(x); } catch (e) { return false; } });
          if (aday && ilanMi(aday)) { son = aday; doc = await sayfaGetir(aday); son = doc._son || aday; }
        }
        u = new URL(son); const site = siteOf(u.host);
        if (!P[site]) return cevap({ hata: 'Link bir ilan sayfasına gitmiyor (Emlakjet, Hepsiemlak, Sahibinden)' });
        const temiz = u.origin + u.pathname;
        if (belgeIle(doc, temiz, () => P[site].kaldirildi())) return cevap({ hata: 'Bu ilan yayından kaldırılmış' });
        const r = belgeIle(doc, temiz, () => P[site].detay()); r.url = temiz;
        if (!(r.fiyat > 0) || !(r.m2 > 0)) { GM_setValue('sonBasarisiz', { url: temiz, t: now(), neden: 'değerleme okunamadı', html: doc.documentElement.outerHTML.slice(0, 400000) }); return cevap({ hata: 'İlanın fiyatı veya m²si okunamadı' }); }
        upsert([r]); const k = r.kaynak + ':' + r.no, rec = db()[k];
        cevap({ ilan: { ...rec, guncel: undefined } }); gonder();
      } catch (er) { cevap({ hata: er.message }); }
    });
    /* panel: tek bir kayıt için çevre bilgisi (GPS ile düzeltilmiş konum ya da diğer cihazdan gelen kayıt) */
    document.addEventListener('arsa-radar-cevre-iste', async (e) => {
      let o = {}; try { o = JSON.parse(e.detail); } catch (x) { return; }
      const cevap = (v) => document.dispatchEvent(new CustomEvent('arsa-radar-cevre-geldi', { detail: JSON.stringify({ id: o.id, ...v }) }));
      try { const c = await cevreHesapla(o); cevap(c.hata ? { hata: c.hata } : { cevre: c }); }
      catch (er) { cevap({ hata: er.message }); }
    });
    kok.dataset.arCevre = '1';
    document.addEventListener('arsa-radar-takip-guncelle', async () => {
      try { const oz = await takipGuncelle(bildir); if (oz) bildir('BİTTİ|' + oz.join('\n')); gonder(); }
      catch (e) { bildir('Hata: ' + e.message); }
      finally { kok.dataset.arTakip = String(takipler().length); }
    });
  }
  if (PANEL) panelModu();
  else {
    calis();
    // Tek sayfa uygulamalarda (Emlakjet) sayfa değişimini ve geç yüklenen listeleri izle
    setInterval(calis, 1500);
    let mo = null; mo = new MutationObserver(() => { clearTimeout(mo.h); mo.h = setTimeout(() => { if (!P[SITE].detayMi()) { const n = P[SITE].kartlar().length; const f = document.querySelector('#ar-fab button'); if (f && n && !f.textContent.includes(String(n))) { sonUrl = ''; calis(); } } }, 800); });
    mo.observe(document.body, { childList: true, subtree: true });
  }
})();
