process.env.TZ = "Asia/Jerusalem";

const axios = require("axios");
const crypto = require("crypto");
const cron = require("node-cron");
const fs = require("fs");
const http = require("http");
const url = require("url");
const querystring = require("querystring");

let openai = null;
if (process.env.OPENAI_API_KEY) {
  const OpenAI = require("openai");
  openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

const APP_KEY = process.env.ALI_APP_KEY;
const APP_SECRET = process.env.ALI_APP_SECRET;
const TRACKING_ID = process.env.ALI_TRACKING_ID;

const CHANNEL_API_URL = "https://dilim.clickandgo.cfd/api/import/post";
const API_KEY = "987654321";
const WA_CHAT_ID = "120363407216029255@g.us"; 

const GREEN_API_URL = "https://7107.api.greenapi.com"; 
const GREEN_API_ID = "7107571319"; 
const GREEN_API_TOKEN = "7869922969b9444cba16f8edb61b6c7a1e63843e7c414b228c"; 

// 🎟️ הגרלה שבועית (דפים ציבוריים: /join, /me, /r/<קוד>)
const raffle = require("./raffle");
raffle.init({ siteUrl: "https://dont-miss-deals.com/" });   // אימות במייל: צריך משתני סביבה SMTP_* (ראה raffle.js)

const KEYWORDS_FILE = "keywords.json";
const SENT_FILE = "./bot_data/sent_products.json";
const USERS_FILE = "./bot_data/users.json";

// 🛡️ רשימת מילים אסורות
// ("mini" לבד חסם גם מוצרים תקינים כמו מקרן מיני / מאוורר מיני, לכן מסננים רק חצאית/שמלת מיני)
const BLACKLIST_WORDS = ["צלב", "cross", "סקסי", "sexy", "jesus", "christ", "church", "תפילה", "עבודה זרה", "חצאית מיני", "שמלת מיני", "mini skirt", "mini dress", "short dress", "bikini", "ביקיני", "lingerie", "הלבשה תחתונה",
  // דמויות מצוירות / אנימה / קיי-פופ - לא רלוונטי לקהל
  "anime", "אנימה", "bt21", "bts", "kpop", "k-pop", "sanrio", "סנריו", "kitty", "קיטי", "kuromi", "pokemon", "פוקימון", "disney", "דיסני", "marvel", "cartoon", "halloween", "christmas", "skull", "tattoo", "underwear", "swimsuit", "bra "];

// 📈 הגדרות "מה הולך" - רק מוצרים שהרבה אנשים כבר קונים ומרוצים מהם
const MIN_SALES = 1000;       // מינימום מכירות אחרונות
const MIN_RATING = 95;        // מינימום אחוז דירוג חיובי
const MAX_VARIANT_SPREAD = 1.6; // דגם יקר פי 1.6+ מהזול = כנראה "פיתיון" (המחיר הזול הוא לאביזר בלבד) - מדלגים
const MIN_PRICE = 20;         // מתחת לזה זה בעיקר "שטויות" זולות
const MAX_PRICE = 350;
const PAGES_PER_SOURCE = 3;   // כמה עמודים לסרוק מכל מקור (העמודים הראשונים = הכי נמכרים)
const MAX_PAGES = 12;         // כשהעמודים הראשונים כבר "נוצלו" (הכל נשלח) - ממשיכים לחפש עמוק יותר

// ==========================================
// ✨ משתני מערכת, סטטוס ומשתמשים ✨
// ==========================================
let isBotActive = true; 
let isFetching = false;
let botStatus = "🟢 המערכת פעילה וממתינה לדילים";
let lastSentDealTime = "טרם נשלח בסבב הזה";
let lastErrorTime = "אין שגיאות";
let lastErrorMessage = "המערכת תקינה";
let dealHistory = [];

if (!fs.existsSync("./bot_data")) fs.mkdirSync("./bot_data", { recursive: true });

let sentProducts = new Set();
if (fs.existsSync(SENT_FILE)) {
  try { sentProducts = new Set(JSON.parse(fs.readFileSync(SENT_FILE))); } catch(e) {}
}
// "טביעת אצבע" של שם המוצר - תופס את אותו מוצר גם כשמוכר אחר מפרסם אותו עם מספר מוצר אחר
const SENT_TITLES_FILE = "./bot_data/sent_titles.json";
function titleKey(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length > 2).slice(0, 7).join(" ");
}
let sentTitles = new Set();
if (fs.existsSync(SENT_TITLES_FILE)) {
  try { sentTitles = new Set(JSON.parse(fs.readFileSync(SENT_TITLES_FILE))); } catch(e) {}
}

// ניהול משתמשים - יצירת מנהל דיפולטיבי אם לא קיים
let users = [{ username: "M", password: "1", role: "admin" }];
if (fs.existsSync(USERS_FILE)) {
  try { users = JSON.parse(fs.readFileSync(USERS_FILE)); } catch(e) {}
} else {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users));
}

let sessions = {}; // שומר את מי שמחובר עכשיו

let recentKeywords = [];
let postCounter = 0;

// ==========================================
// ⚙️ פונקציות הבוט (מנוע הליבה) ⚙️
// ==========================================
// עונה בישראל לפי החודש - כדי שהטקסטים והמוצרים יתאימו (לא מאוורר בחורף, לא תנור בקיץ)
function israelSeason() {
  const m = Number(new Date().toLocaleString("en-US", { timeZone: "Asia/Jerusalem", month: "numeric" }));
  if (m === 11 || m === 12 || m === 1 || m === 2 || m === 3) return "winter";
  if (m >= 6 && m <= 9) return "summer";
  return m <= 5 ? "spring" : "autumn";
}
const SEASON_HE = { winter: "חורף (קר וגשום)", summer: "קיץ (חם מאוד)", spring: "אביב", autumn: "סתיו" };
const SUMMER_ONLY = ["fan", "mosquito", "sun shade", "cooling", "swimming", "pool"];
const WINTER_ONLY = ["heater", "electric blanket", "heated", "hand warmer", "thermal", "rain cover"];

function getNextKeyword() {
  try {
    if (!fs.existsSync(KEYWORDS_FILE)) return "gadgets";
    const data = JSON.parse(fs.readFileSync(KEYWORDS_FILE, "utf-8"));
    const season = israelSeason();
    const offSeason = season === "winter" ? SUMMER_ONLY : season === "summer" ? WINTER_ONLY : [];
    const keywords = [...new Set(data.keywords || [])].filter(k => !offSeason.some(w => k.includes(w)));
    if (keywords.length === 0) return "gadgets";
    // לא חוזרים על מילת חיפוש עד שעברו רוב המילים האחרות (גיוון מקסימלי בין קטגוריות)
    const fresh = keywords.filter(k => !recentKeywords.includes(k));
    const pool = fresh.length ? fresh : keywords;
    const selected = pool[Math.floor(Math.random() * pool.length)];
    recentKeywords.push(selected);
    while (recentKeywords.length > Math.max(1, Math.floor(keywords.length * 0.7))) recentKeywords.shift();
    return selected;
  } catch (err) { return "gadgets"; }
}

function generateSign(params) {
  const sorted = Object.keys(params).sort();
  let base = APP_SECRET;
  sorted.forEach(key => { base += key + params[key]; });
  base += APP_SECRET;
  return crypto.createHash("md5").update(base).digest("hex").toUpperCase();
}

// 💱 עליאקספרס מחזירה את המחיר בדולר, ואנחנו ממירים לשקלים בעצמנו לפי שער דולר אמיתי ועדכני
// (ההמרה של עליאקספרס לשקל לא תאמה למחיר האמיתי)
let usdIlsRate = null, usdIlsUpdated = 0;
const CONVERSION_MARGIN = 1.02; // עליאקספרס גובה לפי שער גבוה בכ-2% משער הבנק
async function refreshUsdIls() {
  if (usdIlsRate && Date.now() - usdIlsUpdated < 6 * 3600 * 1000) return usdIlsRate;
  const sources = [
    ["https://api.frankfurter.app/latest?from=USD&to=ILS", d => d?.rates?.ILS],
    ["https://open.er-api.com/v6/latest/USD", d => d?.rates?.ILS],
  ];
  for (const [rateUrl, readRate] of sources) {
    try {
      const rate = readRate((await axios.get(rateUrl, { timeout: 10000 })).data);
      if (rate > 2 && rate < 6) { usdIlsRate = rate; usdIlsUpdated = Date.now(); return rate; }
    } catch (err) {}
  }
  return usdIlsRate; // השער האחרון שהצלחנו להביא (או null אם אף פעם לא הצלחנו)
}

function toIls(value, currency) {
  const n = parseFloat(value);
  if (isNaN(n)) return NaN;
  if (currency === "ILS") return n;
  return usdIlsRate ? n * usdIlsRate * CONVERSION_MARGIN : NaN;
}

// מחיר האתר הרגיל (לא מחיר אפליקציה / קונים חדשים) בשקלים, כטווח בין הדגם הזול ליקר
function priceRange(product) {
  const raw = String(product.target_sale_price || "0");
  const currency = product.target_sale_price_currency || "USD";
  const parts = raw.split("-").map(p => toIls(p, currency)).filter(n => !isNaN(n) && n > 0);
  if (!parts.length) return { min: 0, max: 0 };
  return { min: Math.min(...parts), max: Math.max(...parts) };
}

function extractLowestPrice(product) {
  return priceRange(product).min;
}

// עליאקספרס מחזירים את כמות המכירות בשדה lastest_volume (כן, עם שגיאת הכתיב), ולא sale_volume
function getSales(product) {
  return parseInt(product.lastest_volume || product.sale_volume || 0, 10) || 0;
}

function getRating(product) {
  return parseFloat(String(product.evaluate_rate || "0").replace("%", "")) || 0;
}

// ציון "כמה זה הולך": מכירות הן העיקר, ואחריהן דירוג והנחה
function scoreProduct(product) {
  const sales = getSales(product);
  const rating = getRating(product);
  const discount = parseFloat(String(product.discount || "0").replace("%", "")) || 0;
  // מוצר "שווה" (לא רק הכי זול) מקבל בונוס, כדי שלא יעלו רק צעצועים של 10 ש"ח
  const price = extractLowestPrice(product);
  return Math.log10(sales + 1) * 10 + (rating - MIN_RATING) * 0.5 + discount * 0.05 + Math.log10(price + 1) * 6;
}

// hotproduct.query = המוצרים החמים של עליאקספרס, product.query = חיפוש רגיל לפי הכי נמכרים
async function queryProducts(method, keyword, page) {
  const params = {
    app_key: APP_KEY, method, timestamp: Date.now(), format: "json", v: "2.0", sign_method: "md5",
    keywords: keyword, page_no: page, page_size: 50, tracking_id: TRACKING_ID, ship_to_country: "IL", target_currency: "USD", target_language: "EN",
    sort: "LAST_VOLUME_DESC"
  };
  params.sign = generateSign(params);
  try {
    const response = await axios.get("https://api-sg.aliexpress.com/sync", { params });
    const key = method.replace(/\./g, "_") + "_response";
    return response.data?.[key]?.resp_result?.result?.products?.product || [];
  } catch (err) { return []; }
}

// המוצר חייב להיות באמת מה שחיפשנו: שם המוצר (באנגלית) צריך להכיל את מילת המפתח העיקרית
// ("smart watch" -> "watch"), אחרת החיפוש מחזיר דברים אקראיים כמו מחזיקי מפתחות
const GENERIC_WORDS = new Set(["for", "with", "and", "the", "men's", "men", "kids", "portable", "smart", "electric", "products", "gadgets", "accessories", "set", "kit", "wireless"]);
function isRelevant(title, keyword) {
  const words = keyword.toLowerCase().split(/\s+/).filter(w => w.length > 2 && !GENERIC_WORDS.has(w));
  if (!words.length) return true;
  const head = words[words.length - 1].replace(/s$/, "");
  return title.includes(head);
}

async function findCandidates(keyword, fromPage = 1, toPage = PAGES_PER_SOURCE) {
  const seen = new Set();
  const candidates = [];
  for (const method of ["aliexpress.affiliate.hotproduct.query", "aliexpress.affiliate.product.query"]) {
    for (let page = fromPage; page <= toPage; page++) {
      const products = await queryProducts(method, keyword, page);
      if (!products.length) break;
      for (const product of products) {
        if (seen.has(product.product_id) || sentProducts.has(product.product_id)) continue;
        seen.add(product.product_id);
        const title = (product.product_title || "").toLowerCase();
        if (sentTitles.has(titleKey(title))) continue;      // אותו מוצר ממוכר אחר (מספר מוצר שונה, אותו שם)
        if (BLACKLIST_WORDS.some(word => title.includes(word))) continue;
        if (!isRelevant(title, keyword)) continue;
        const { min: price, max: maxPrice } = priceRange(product);
        if (price < MIN_PRICE || price > MAX_PRICE) continue;
        if (maxPrice > price * MAX_VARIANT_SPREAD) continue;
        if (getSales(product) < MIN_SALES) continue;
        const rating = getRating(product);
        if (!rating || rating < MIN_RATING) continue;
        candidates.push(product);
      }
    }
  }
  return candidates.sort((a, b) => scoreProduct(b) - scoreProduct(a));
}

async function generateAffiliateLink(originalUrl) {
  const params = {
    app_key: APP_KEY, method: "aliexpress.affiliate.link.generate", timestamp: Date.now(), format: "json", v: "2.0", sign_method: "md5",
    source_values: originalUrl, tracking_id: TRACKING_ID, promotion_link_type: 2
  };
  params.sign = generateSign(params);
  try {
    const response = await axios.get("https://api-sg.aliexpress.com/sync", { params });
    return response.data?.aliexpress_affiliate_link_generate_response?.resp_result?.result?.promotion_links?.promotion_link?.[0]?.promotion_link || null;
  } catch (err) { return null; }
}

// 🖼️ בודקים שהתמונה באמת נטענת לפני ששולחים (אחרת יוצא פוסט עם תמונה שבורה)
async function resolveImageUrl(product) {
  const raw = (product.product_main_image_url || product.product_small_image_urls?.string?.[0] || "").trim();
  if (!raw) return null;
  const direct = raw.startsWith("//") ? "https:" + raw : raw.replace(/^http:\/\//, "https://");
  const proxied = `https://images.weserv.nl/?w=400&url=${encodeURIComponent(direct.replace(/^https:\/\//, ""))}`;
  for (const candidate of [proxied, direct]) {
    try {
      const res = await axios.get(candidate, { responseType: "arraybuffer", timeout: 10000 });
      if (String(res.headers["content-type"] || "").startsWith("image/")) return candidate;
    } catch (err) {}
  }
  return null;
}

// ✍️ גיוון בטקסטים - כל פוסט מקבל סגנון פתיחה, אימוג'י ושורת מחיר אחרים
const POST_STYLES = [
  "פתח בשאלה מסקרנת שפונה ישירות לקורא",
  "פתח במשפט שמתאר רגע מוכר מהיום-יום שבו המוצר הזה עוזר",
  "פתח בתחושת דחיפות - הדיל הזה לא יחכה הרבה זמן",
  "פתח בבעיה יומיומית שהמוצר הזה פותר",
  "פתח במספר מרשים מתוך הנתונים (מכירות / דירוג / הנחה)",
  "פתח ישר במה שהמוצר עושה ולמה זה שימושי, במשפט אחד ענייני",
  "פתח בהשוואה למה שמשלמים על זה בחנות בארץ",
  "פתח במשפט קצר וחד של 3-4 מילים עם סימן קריאה",
];
// ביטויי "פצצה" ישראליים - בכל פוסט נבחרים 2 אחרים, כדי שיהיה מפוצץ אבל לא חוזר על עצמו
const HYPE_WORDS = [
  "מחיר מטורף", "שווה כל שקל", "פצצה של מוצר", "מחיר מצחיק", "חובה בכל בית", "עף מהמדפים",
  "לפני שייגמר", "דיל לא נורמלי", "חבל על הזמן", "מחיר שלא חוזר", "הדיל של השבוע", "אין מה לחשוב",
  "תפוס לפני כולם", "שדרוג רציני", "מחיר רצפה", "קונים בלי לחשוב פעמיים", "פשוט חובה", "מחיר הזוי",
  "תענוג אמיתי", "סוף הסיפור", "הכי משתלם שיש", "רץ חזק", "חוסך כאב ראש", "אחד שחייבים"
];
const BULLET_EMOJIS = ["✅", "🔥", "⚡", "⭐", "👌", "💪", "🎯", "✔️", "🚀"];
// "החל מ-": המחיר הוא של הדגם הזול במבצע - ככה זה תמיד נכון גם כשבדף מוצג דגם אחר
const PRICE_LINES = [
  p => `💥 מחיר: החל מ-${p}₪ בלבד! 💥`,
  p => `🔥 החל מ-${p}₪ בלבד! 🔥`,
  p => `💸 במחיר מטורף - החל מ-${p}₪!`,
  p => `🤑 שווה כל שקל - החל מ-${p}₪!`,
  p => `⚡ מחיר דיל: החל מ-${p}₪ ⚡`,
  p => `🎉 כל זה החל מ-${p}₪ בלבד!`,
];
let recentOpenings = [];
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

async function generateMarketingText(product, price) {
  const title = product.product_title;
  // עליאקספרס מציגה מחיר בלי מע"מ ("Tax excluded") - המע"מ והמשלוח מתווספים רק בקופה
  const priceLine = pick(PRICE_LINES)(price) + "\n⏳ מחיר המבצע נכון לרגע הפרסום, לפני מע\"מ ומשלוח (מתווספים בקופה), ומשתנה לפי דגם/צבע";
  // בלי AI אין טקסט טוב ואין סינון צניעות - לא מפרסמים בכלל (במקום לשלוח רק את שם המוצר)
  if (!openai) { lastErrorTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" }); lastErrorMessage = "אין מפתח OpenAI - לא נשלחים דילים"; return "AI_ERROR"; }

  // נתונים אמיתיים מהמוצר, כדי שההתלהבות תישען על עובדות ולא על המצאות
  const facts = [];
  const sales = getSales(product);
  if (sales) facts.push(`נמכר כבר ${sales.toLocaleString("en-US")} פעמים`);
  const rating = getRating(product);
  if (rating) facts.push(`${rating}% דירוג חיובי מקונים`);
  const discount = parseFloat(String(product.discount || "0").replace("%", "")) || 0;
  if (discount >= 10) facts.push(`${discount}% הנחה`);
  const original = toIls(String(product.target_original_price || "0").split("-")[0], product.target_original_price_currency || "USD") || 0;
  if (original > price * 1.1) facts.push(`מחיר מקורי ${Math.round(original)}₪`);

  const bullets = 3 + Math.floor(Math.random() * 3);
  try {
    const prompt = `
משימה: כתוב פוסט שיווקי קצר, סוחף ומפוצץ באנרגיה בעברית לדיל מעליאקספרס, לקהל חרדי שומר תורה ומצוות.
חוק סינון: החזר אך ורק את המילה REJECT אם המוצר:
  - אינו צנוע, או שהוא סמל דתי נוצרי (צלב) / של דת אחרת,
  - קשור לדמויות מצוירות, אנימה, קיי-פופ, סלבריטאים, או חגים לא יהודיים,
  - הוא שטות זולה / מחזיק מפתחות / קישוט חסר תועלת שמבוגר לא באמת צריך,
  - הוא מוצר נישה לחובבים ולא משהו שמשפחה ישראלית רגילה קונה (גיימינג, מקלדות מכניות, ציוד מחשבים/צילום/אלקטרוניקה מקצועי, חלקי חילוף),
  - הוא טאבלט, טלפון, או מכשיר שעיקרו גלישה באינטרנט / משחקי מסך,
  - השימוש העיקרי שלו הוא צפייה בסרטים / טלוויזיה / סדרות (מקרן, סטרימר, TV box).
אם המוצר תקין (שם המוצר נתון באנגלית - כתוב עליו בעברית):
- ${pick(POST_STYLES)}.
- אחרי הפתיחה: ${bullets} יתרונות בנקודות, כל נקודה מתחילה ב-${pick(BULLET_EMOJIS)} ומשפט קצר וקולע.
- טון נלהב ומרגש עם קריאות התלהבות, כמו חבר שממליץ בהתרגשות - אבל בשפה נקייה ומכובדת בלבד (בלי מילים כמו סקסי).
${facts.length ? `- אפשר לשלב את הנתונים האמיתיים האלה: ${facts.join(", ")}. אל תמציא מספרים אחרים.` : "- אל תמציא מספרים, מכירות או דירוגים."}
${recentOpenings.length ? `- אל תפתח כמו הפוסטים הקודמים: ${recentOpenings.map(o => `"${o}"`).join(" | ")}` : ""}
- עברית טבעית ופשוטה, כמו ישראלי שכותב לחבר בוואטסאפ. בלי תרגומים מוזרים ובלי מטאפורות מפוצצות (אסור: "מקדש", "שאבתי מהמרחבים", "קסם", "מהפכה", "חוויה קולנועית").
- הטקסט חייב להיות מפוצץ באנרגיה ובסלנג ישראלי עם סימני קריאה. שלב בו באופן טבעי את הביטויים: "${pick(HYPE_WORDS)}" ו-"${pick(HYPE_WORDS)}", וסיים במשפט קצר ודוחף לקנייה.
- עכשיו ${SEASON_HE[israelSeason()]} בישראל. אל תזכיר עונה אחרת (למשל אל תכתוב "הקיץ כבר כאן" בחורף). אם המוצר לא קשור לעונה - פשוט אל תזכיר עונה בכלל.
- אסור לפתוח ב"וואו", "תראו מה מצאנו", "גילינו", "מצאנו", "חייבים לשתף", "אתם לא תאמינו" או "הידעתם" - ואסור להשתמש בביטויים האלה בכלל.
- כתוב את סוג המוצר בעברית פשוטה (למשל "מנורת מסך"). אסור לכתוב את שם המוצר או שם החברה באנגלית.
- אל תמציא מפרטים טכניים. מותר להזכיר רק נתון שמופיע בשם המוצר, ואם יש בו נתונים סותרים (למשל 4K וגם 1080P) - אל תזכיר אף אחד מהם.
- אל תזכיר סרטים, סדרות, טלוויזיה, מוזיקה או בילויים - תתמקד בתועלת המעשית בבית, בעבודה, ברכב ובמשפחה.
- אל תזכיר את הקהל בטקסט (בלי "למשפחה חרדית", "לבית שומר תורה" וכדומה) - פשוט תמליץ על המוצר.
- בלי כותרות, בלי מחיר, בלי קישור ובלי שם המוצר בסוף (הם יתווספו אוטומטית).
שם המוצר: ${title}`.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");   // חצי אימוג'י שבור = OpenAI דוחה את כל הבקשה

    // ניסיון חוזר אחד אם OpenAI נכשל רגעית (עומס / חיבור)
    let completion;
    try {
      completion = await openai.chat.completions.create({ model: "gpt-4o-mini", messages: [{ role: "user", content: prompt }], temperature: 0.8 });
    } catch (firstErr) {
      await new Promise(r => setTimeout(r, 3000));
      completion = await openai.chat.completions.create({ model: "gpt-4o-mini", messages: [{ role: "user", content: prompt }], temperature: 0.8 });
    }
    const body = completion.choices[0].message.content.trim();
    if (body.includes("REJECT")) return "REJECT";
    recentOpenings.push(Array.from(body.split("\n")[0]).slice(0, 60).join(""));   // חיתוך לפי תווים שלמים, לא באמצע אימוג'י
    if (recentOpenings.length > 5) recentOpenings.shift();
    return `${body}\n\n${priceLine}`;
  } catch (err) {
    // מציג את השגיאה בלוח הבקרה (למשל: נגמר הקרדיט ב-OpenAI) ולא שולח פוסט עלוב
    lastErrorTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
    lastErrorMessage = "OpenAI: " + err.message;
    console.log("❌ שגיאה ב-OpenAI:", err.message);
    return "AI_ERROR";
  }
}

async function sendToChannel(text) {
  try {
    await axios.post(CHANNEL_API_URL, { text: text, author: "Deals Bot", timestamp: new Date().toISOString() }, { headers: { "Content-Type": "application/json", "X-API-Key": API_KEY } });
  } catch (err) { console.log("❌ שגיאה בערוץ:", err.message); }
}

async function sendToGreenApi(imgUrl, text) {
    try {
        if (imgUrl) {
            const endpoint = `${GREEN_API_URL}/waInstance${GREEN_API_ID}/sendFileByUrl/${GREEN_API_TOKEN}`;
            await axios.post(endpoint, { chatId: WA_CHAT_ID, urlFile: imgUrl, fileName: "deal.jpg", caption: text });
        } else {
            const textEndpoint = `${GREEN_API_URL}/waInstance${GREEN_API_ID}/sendMessage/${GREEN_API_TOKEN}`;
            await axios.post(textEndpoint, { chatId: WA_CHAT_ID, message: text });
        }
    } catch (err) { console.log("❌ שגיאה בוואטסאפ:", err.message); }
}

async function fetchDeal() {
  if (!isBotActive || isFetching) return;
  isFetching = true; botStatus = "🔍 מתחיל סריקה עמוקה בעליאקספרס...";
  try {
    postCounter++;
    let foundDeal = false, aiFailed = false;

    // בלי שער דולר עדכני אי אפשר לחשב מחיר נכון - לא שולחים
    if (!(await refreshUsdIls())) {
      lastErrorTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
      lastErrorMessage = "לא הצלחתי להביא שער דולר - לא נשלחים דילים";
      return;
    }

    // תמיד מתחילים מהעמודים הראשונים (הכי נמכרים) ומדלגים על מה שכבר נשלח.
    // אם למילת חיפוש אין כרגע מוצר חם מספיק - עוברים למילה אחרת (עד 3 ניסיונות)
    for (let attempt = 0; attempt < 5 && !foundDeal; attempt++) {
      const currentKeyword = getNextKeyword();
      let candidates = await findCandidates(currentKeyword);
      if (!candidates.length) candidates = await findCandidates(currentKeyword, PAGES_PER_SOURCE + 1, MAX_PAGES);

      for (const product of candidates.slice(0, 15)) {
        const price = extractLowestPrice(product);
        const link = await generateAffiliateLink(product.product_detail_url);
        if (link) {
          // מוצר בלי תמונה תקינה - מדלגים לבא בתור
          const imgUrl = await resolveImageUrl(product);
          if (!imgUrl) continue;

          const finalPrice = Math.floor(price * 100) / 100;
          const messageBodyText = await generateMarketingText(product, finalPrice);
          
          // AI לא זמין - עוצרים את הסבב (בלי AI לא שולחים כלום)
          if (messageBodyText === "AI_ERROR") { aiFailed = true; attempt = 99; break; }
          // סינון AI
          if (messageBodyText.includes("REJECT")) { sentProducts.add(product.product_id); continue; }

          foundDeal = true;
          const fullText = `${messageBodyText}\n\n${pick(["🛒 לינק לרכישה:", "👇 להזמנה:", "🛍️ לקנייה מהירה:", "👉 לינק לדיל:"])}\n${link}`;
          
          await sendToChannel(`![](${imgUrl})\n\n${fullText}`);
          await sendToGreenApi(imgUrl, fullText);
          
          sentProducts.add(product.product_id);
          fs.writeFileSync(SENT_FILE, JSON.stringify([...sentProducts]));
          sentTitles.add(titleKey(product.product_title));
          fs.writeFileSync(SENT_TITLES_FILE, JSON.stringify([...sentTitles]));
          
          lastSentDealTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
          dealHistory.unshift({ time: lastSentDealTime.split(',')[1], title: product.product_title });
          if (dealHistory.length > 5) dealHistory.pop();
          break;
        }
      }
    }
    // שלא יהיה שוב שקט בלי הסבר: מציגים בלוח הבקרה שלא נמצא מוצר חדש
    if (!foundDeal && !aiFailed) {
      lastErrorTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
      lastErrorMessage = "לא נמצא מוצר חדש שעומד בכל התנאים בסבב הזה";
    }
  } catch (error) {
    lastErrorTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" }); lastErrorMessage = error.message;
  } finally {
    isFetching = false; botStatus = isBotActive ? "🟢 יושב בשקט וממתין לטיימר" : "🔴 הבוט כבוי";
  }
}

const cronOptions = { timezone: "Asia/Jerusalem" };
cron.schedule("*/20 8-23 * * 0-4", fetchDeal, cronOptions);
cron.schedule("*/20 8-14 * * 5", fetchDeal, cronOptions);
cron.schedule("*/20 22-23 * * 6", fetchDeal, cronOptions);
cron.schedule("*/20 0-1 * * 0", fetchDeal, cronOptions);

// ==========================================
// 🌐 שרת ולוח בקרה (כולל אבטחה וניהול משתמשים) 🌐
// ==========================================
function parseCookies(request) {
    const list = {};
    const cookieHeader = request.headers?.cookie;
    if (!cookieHeader) return list;
    cookieHeader.split(`;`).forEach(function(cookie) {
        let [name, ...rest] = cookie.split(`=`);
        name = name?.trim();
        if (!name) return;
        list[name] = decodeURIComponent(rest.join(`=`).trim());
    });
    return list;
}

const port = process.env.PORT || 8000;
http.createServer((req, res) => {
    const parsedUrl = url.parse(req.url, true);
    const cookies = parseCookies(req);
    const sessionToken = cookies['session_id'];
    const currentUsername = sessions[sessionToken];
    const currentUser = users.find(u => u.username === currentUsername);

    // דפי ההגרלה פתוחים לכולם (בלי התחברות ללוח הבקרה)
    if (raffle.isPublicRoute(parsedUrl.pathname)) {
        raffle.handle(req, res, parsedUrl, cookies).catch(err => { console.log("❌ שגיאה בהגרלה:", err.message); try { res.writeHead(500); res.end(); } catch (e) {} });
        return;
    }

    // ניתוק משתמש
    if (parsedUrl.pathname === '/logout') {
        delete sessions[sessionToken];
        res.writeHead(302, { 'Location': '/', 'Set-Cookie': 'session_id=; Expires=Thu, 01 Jan 1970 00:00:00 GMT' });
        res.end(); return;
    }

    // טיפול בבקשות POST (התחברות, כיבוי, הודעות, ניהול משתמשים)
    if (req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', async () => {
            const formData = querystring.parse(body);

            // 1. התחברות
            if (parsedUrl.pathname === '/login') {
                const user = users.find(u => u.username === formData.username && u.password === formData.password);
                if (user) {
                    const token = crypto.randomBytes(16).toString('hex');
                    sessions[token] = user.username;
                    res.writeHead(302, { 'Location': '/', 'Set-Cookie': `session_id=${token}; HttpOnly` });
                } else {
                    res.writeHead(302, { 'Location': '/?error=1' });
                }
                res.end(); return;
            }

            // חסימת פעולות אם לא מחובר
            if (!currentUser) { res.writeHead(302, { 'Location': '/' }); res.end(); return; }
            const isAdmin = currentUser.role === 'admin';
            const isEditor = isAdmin || currentUser.role === 'editor';

            // 2. כיבוי והפעלה (עורך ומנהל)
            if (parsedUrl.pathname === '/toggle' && isEditor) {
                isBotActive = !isBotActive;
                botStatus = isBotActive ? "🟢 יושב בשקט וממתין לטיימר" : "🔴 הבוט כבוי על ידי מפעיל";
            }
            
            // 3. שליחת הודעה יזומה (עורך ומנהל)
            if (parsedUrl.pathname === '/broadcast' && isEditor && formData.custom_msg) {
                await sendToChannel(formData.custom_msg);
                await sendToGreenApi(null, formData.custom_msg);
                lastSentDealTime = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
                dealHistory.unshift({ time: lastSentDealTime.split(',')[1], title: "📣 הודעה יזומה: " + formData.custom_msg.substring(0,20) });
            }

            // הגרלה שבועית - הגרלת זוכה (מנהל בלבד)
            if (parsedUrl.pathname === '/raffle/draw' && isAdmin) {
                const win = await raffle.draw(formData.notify === "1");
                if (win) dealHistory.unshift({ time: new Date().toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem" }), title: "🏆 זוכה בהגרלה: " + win.name });
            }

            // 4. ניהול משתמשים - הוספה (מנהל בלבד)
            if (parsedUrl.pathname === '/add_user' && isAdmin) {
                if (formData.new_username && formData.new_password && formData.new_role) {
                    if (!users.find(u => u.username === formData.new_username)) {
                        users.push({ username: formData.new_username, password: formData.new_password, role: formData.new_role });
                        fs.writeFileSync(USERS_FILE, JSON.stringify(users));
                    }
                }
            }

            // 5. ניהול משתמשים - מחיקה (מנהל בלבד, לא יכול למחוק את עצמו)
            if (parsedUrl.pathname === '/delete_user' && isAdmin) {
                if (formData.del_username && formData.del_username !== currentUser.username) {
                    users = users.filter(u => u.username !== formData.del_username);
                    fs.writeFileSync(USERS_FILE, JSON.stringify(users));
                    // נתק את המשתמש שנמחק
                    for (let t in sessions) { if (sessions[t] === formData.del_username) delete sessions[t]; }
                }
            }

            res.writeHead(302, { 'Location': '/' }); res.end();
        });
        return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });

    // מסך התחברות למי שלא מחובר
    if (!currentUser) {
        res.end(`
        <!DOCTYPE html><html dir="rtl" lang="he"><head><title>התחברות למערכת</title>
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>body{font-family:sans-serif;background:#e9ecef;text-align:center;padding:50px 20px;} .box{background:white;padding:30px;border-radius:10px;max-width:300px;margin:auto;box-shadow:0 4px 10px rgba(0,0,0,0.1);} input,button{width:100%;padding:10px;margin:10px 0;box-sizing:border-box;border-radius:5px;} button{background:#007bff;color:white;border:none;cursor:pointer;} .err{color:red;font-size:14px;}</style></head>
        <body><div class="box"><h2>🔒 כניסה למערכת</h2>
        ${parsedUrl.query.error ? '<div class="err">שם משתמש או סיסמה שגויים</div>' : ''}
        <form action="/login" method="POST">
        <input type="text" name="username" placeholder="שם משתמש" required>
        <input type="password" name="password" placeholder="סיסמה" required>
        <button type="submit">התחבר</button></form></div></body></html>
        `);
        return;
    }

    // משתני הרשאות עבור ה-HTML
    const isAdmin = currentUser.role === 'admin';
    const isEditor = isAdmin || currentUser.role === 'editor';
    const roleHebrew = isAdmin ? "👑 מנהל" : (isEditor ? "✍️ עורך" : "👁️ צופה");

    // הדפסת לוח הבקרה למחוברים
    res.end(`
    <!DOCTYPE html><html dir="rtl" lang="he"><head><title>לוח בקרה מאובטח</title>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        body{font-family:sans-serif;background:#f4f7f6;text-align:center;padding:20px;}
        .card{background:white;padding:25px;border-radius:12px;max-width:550px;margin:auto;box-shadow:0 5px 15px rgba(0,0,0,0.1);}
        .header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eee;padding-bottom:10px;margin-bottom:20px;}
        .logout{color:red;text-decoration:none;font-size:14px;font-weight:bold;}
        .status{padding:15px;background:${isBotActive ? '#d4edda' : '#f8d7da'};color:${isBotActive ? '#155724' : '#721c24'};border-radius:8px;font-weight:bold;margin-bottom:20px;}
        .btn{padding:12px 20px;border:none;border-radius:6px;cursor:pointer;color:white;font-weight:bold;width:100%;margin-bottom:10px;}
        .btn-toggle{background:${isBotActive ? '#dc3545' : '#28a745'};}
        .btn-send{background:#007bff;}
        .box{background:#f8f9fa;padding:15px;border-radius:8px;margin-bottom:20px;text-align:right;border:1px solid #dee2e6;}
        textarea, select, input{width:100%;padding:10px;margin-top:5px;box-sizing:border-box;border:1px solid #ccc;border-radius:5px;}
        .history{font-size:13px;} .user-row{display:flex;justify-content:space-between;border-bottom:1px solid #eee;padding:5px 0;}
    </style></head>
    <body>
        <div class="card">
            <div class="header">
                <div>שלום, <strong>${currentUser.username}</strong> (${roleHebrew})</div>
                <a href="/logout" class="logout">🚪 התנתק</a>
            </div>
            
            <h2>🤖 בוט הדילים</h2>
            <div class="status">${botStatus}</div>

            ${isEditor ? `
            <form action="/toggle" method="POST">
                <button type="submit" class="btn btn-toggle">${isBotActive ? '⏸️ השהה את הבוט' : '▶️ הפעל את הבוט'}</button>
            </form>
            <div class="box">
                <form action="/broadcast" method="POST">
                    <strong>📣 שלח הודעה יזומה (ערוץ + וואטסאפ):</strong>
                    <textarea name="custom_msg" required></textarea>
                    <button type="submit" class="btn btn-send">שגר הודעה</button>
                </form>
            </div>
            ` : '<div class="box" style="text-align:center;">👁️ יש לך הרשאות צפייה בלבד.</div>'}

            <div class="box history">
                <strong>📜 פעולות אחרונות:</strong><br>
                ${dealHistory.length ? dealHistory.map(d => `<div>⏰${d.time} | ${d.title.substring(0,35)}...</div>`).join('') : 'אין נתונים'}
                <hr>
                🛍️ סה"כ דילים בכספת: <strong>${sentProducts.size}</strong><br>
                ⚠️ שגיאה אחרונה: ${lastErrorTime} (${lastErrorMessage})
            </div>

            ${isAdmin ? raffle.adminHtml() : ''}

            ${isAdmin ? `
            <div class="box">
                <strong style="color:#d35400;">👑 ניהול משתמשים (מנהל בלבד)</strong>
                <hr>
                ${users.map(u => `
                    <div class="user-row">
                        <span>👤 ${u.username} (${u.role})</span>
                        ${u.username !== currentUser.username ? `<form action="/delete_user" method="POST" style="margin:0;"><input type="hidden" name="del_username" value="${u.username}"><button type="submit" style="background:red;color:white;border:none;border-radius:3px;cursor:pointer;">מחק</button></form>` : ''}
                    </div>
                `).join('')}
                <hr>
                <form action="/add_user" method="POST">
                    <input type="text" name="new_username" placeholder="שם משתמש חדש" required>
                    <input type="text" name="new_password" placeholder="סיסמה" required>
                    <select name="new_role">
                        <option value="viewer">צופה (Viewer)</option>
                        <option value="editor">עורך (Editor)</option>
                        <option value="admin">מנהל (Admin)</option>
                    </select>
                    <button type="submit" class="btn" style="background:#28a745; margin-top:10px;">➕ הוסף משתמש</button>
                </form>
            </div>
            ` : ''}

            <button onclick="location.reload()" style="padding:10px; border-radius:5px; cursor:pointer;">🔄 רענן עמוד</button>
        </div>
    </body></html>
    `);
}).listen(port);
