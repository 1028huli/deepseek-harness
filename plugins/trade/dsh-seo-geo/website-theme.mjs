// Layout adjustments for the independently designed first-party templates.
export const themeStyle = `
.site-header .brand-logo{display:block;max-height:40px;max-width:90px;object-fit:contain}
.category-nav{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 22px}
.category-nav a{border:1px solid var(--line);background:var(--paper,#fff);border-radius:6px;padding:7px 13px;text-decoration:none;font-size:.86rem;font-weight:620}
.category-nav a:hover{border-color:var(--accent)}
.catalog-group{scroll-margin-top:24px}
.seller-highlights{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));border-top:1px solid var(--line);border-bottom:1px solid var(--line);gap:0 22px}
.hero+.seller-highlights{margin-top:clamp(18px,3vw,46px)}.seller-highlights+.collection{margin-top:clamp(34px,5vw,72px)}
.highlight{padding:22px 6px}.highlight h3{font-size:1rem}.highlight p{margin-top:6px;font-size:.86rem}
.store-action-card{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:12px}
.store-action-card .button{min-height:35px;padding:6px 11px;cursor:pointer}
.card-body .title{color:var(--ink);text-decoration:none}.card-body .title:hover{text-decoration:underline;text-underline-offset:3px}
.cover-banner img{filter:brightness(.82)}
[data-theme=industrial]{--ink:#122a35;--accent:#11636d;--mute:#48636b;--line:#d9e4e5;background:#f6f8f8;color:var(--ink)}
[data-theme=industrial] .site-header{background:#fff;border-color:#dce5e6}
[data-theme=industrial] .site-header .button,[data-theme=industrial] .hero-copy .primary{background:#d4eee8;color:#153d40;border-color:#d4eee8}
[data-theme=industrial] .hero{position:relative;background:linear-gradient(120deg,#112630,#183a49);border-radius:5px;color:#f7fcfc;border:0;min-height:350px}
[data-theme=industrial] .hero.has-media{min-height:400px}
[data-theme=industrial] .hero.has-media.has-photo{display:grid;grid-template-columns:minmax(0,1fr)}
[data-theme=industrial] .hero.has-photo .hero-copy{position:relative;z-index:1;max-width:780px}
[data-theme=industrial] .cover-banner{position:absolute;inset:0;background:#102632}
[data-theme=industrial] .cover-banner img{object-position:65%;opacity:.59}
[data-theme=industrial] .cover-banner::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,#102632 0%,#102632a3 45%,transparent 100%)}
[data-theme=industrial] .hero p,[data-theme=industrial] .hero-market,[data-theme=industrial] .hero .subtle{color:#d3e8e8}
[data-theme=industrial] .hero-copy h1{font-size:clamp(2.5rem,5.3vw,5.3rem);letter-spacing:-.038em}
[data-theme=industrial] .card{border-radius:5px}
[data-theme=industrial] .card-media{aspect-ratio:5/3;background:#e7eeee}
[data-theme=industrial] .highlight{border-inline-start:2px solid #bdd4d5;padding-inline-start:17px}
[data-theme=industrial] .inquiry{background:#e8f0ef;border-radius:7px}
[data-theme=studio]{--ink:#28352b;--accent:#435d42;--mute:#586858;--line:#dce1d4;background:#faf9f3;color:var(--ink)}
[data-theme=studio] .site-header{background:#faf9f3}
[data-theme=studio] h1,[data-theme=studio] h2{font-family:Georgia,serif;letter-spacing:-.04em;font-weight:500}
[data-theme=studio] .hero{background:#efefdf;border-radius:4px}
[data-theme=studio] .hero.has-media{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
[data-theme=studio] .hero-photo{margin:14px;background:#e7eadd;border-radius:3px;overflow:hidden;min-height:0}
[data-theme=studio] .hero-photo img{object-fit:cover;height:100%;min-height:390px}
[data-theme=studio] .card,[data-theme=studio] .site-header .button{border-radius:5px}
[data-theme=studio] .card-media{aspect-ratio:4/3;background:#f0efe6}
[data-theme=studio] .inquiry{background:#edf0e6;border-radius:5px}
[data-theme=market]{--ink:#1d253a;--accent:#294f8f;--mute:#4c5970;--line:#dbe1ed;background:#f7f9fc;color:var(--ink)}
[data-theme=market] .site-header{background:#fff;border-color:#dbe1ed}
[data-theme=market] .site-header .button{background:#e9eef9;border-color:#e9eef9;color:var(--accent)}
[data-theme=market] .hero{background:#eaf0fa;border-radius:11px;min-height:270px}
[data-theme=market] .hero.has-media{grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr)}
[data-theme=market] .hero-copy{padding:clamp(20px,4vw,54px)}
[data-theme=market] .hero-copy h1{font-size:clamp(2.3rem,5vw,4.5rem)}
[data-theme=market] .hero-photo img{min-height:320px;max-height:490px}
[data-theme=market] .grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,205px),1fr))}
[data-theme=market] .card-media{aspect-ratio:1.14;background:#edf1f7}
[data-theme=market] .category-nav{padding:9px;border:1px solid var(--line);border-radius:7px;background:#eff3f9}
[data-theme=market] .card-body{padding:14px}
[data-theme=collection]{--ink:#372b27;--accent:#803e32;--mute:#675451;--line:#eee1d8;background:#fdf9f5;color:var(--ink)}
[data-theme=collection] .site-header{background:#fdf9f5}
[data-theme=collection] h1,[data-theme=collection] h2{font-family:Georgia,serif;letter-spacing:-.045em;font-weight:500}
[data-theme=collection] .hero{background:#f2e3db;border-radius:2px;align-items:center}
[data-theme=collection] .hero.has-media{grid-template-columns:minmax(0,.75fr) minmax(0,1.25fr)}
[data-theme=collection] .hero-photo{background:#ecd9d2}
[data-theme=collection] .hero-photo img{min-height:410px;max-height:640px}
[data-theme=collection] .grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr))}
[data-theme=collection] .card{border-radius:3px}.card .button.subtle{padding-inline:0}
[data-theme=collection] .card-media{aspect-ratio:4/5;background:#f4eae5}
[data-theme=collection] .card-media img{object-fit:cover}
[data-theme=collection] .category-nav a{border-radius:999px}
@media(max-width:760px){
  [data-theme] .hero.has-media{grid-template-columns:1fr}
  [data-theme] .hero-photo img{height:auto;min-height:225px;max-height:380px}
  [data-theme=industrial] .hero.has-photo{min-height:345px}
  [data-theme=industrial] .cover-banner img{height:100%;min-height:100%;max-height:none;object-position:center}
  [data-theme=industrial] .cover-banner::after{background:#10263292}
}
@media(max-width:510px){[data-theme=market] .grid,[data-theme=collection] .grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:325px){[data-theme=market] .grid,[data-theme=collection] .grid{grid-template-columns:1fr}}
`
