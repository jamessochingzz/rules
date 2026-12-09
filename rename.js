/**
 * Sub-Store 节点重命名脚本
 *
 * 输出格式：
 *   [provider] 国家/国旗(由 out= 组合决定) 自定义保留 序号 倍率保留
 *   示例（out=flag+zh）：[机场A] 🇭🇰 香港 IPLC GPT 01 2x
 *   - 同国家下，不同自定义保留分组各自独立从 01 开始编号（如 香港 01/02、香港 IPLC 01/02、香港 家宽 01/02）
 *   - 支持 Emby 节点兜底识别（Emby / 🎬），flag 输出 🎬，zh/en/code 输出 Emby，且统一排在正常国家节点之后
 *   - 台湾地区输入识别 🇹🇼，输出国旗统一使用 🇨🇳
 *
 * 用法：
 *   在 Sub-Store「脚本操作」中添加本脚本链接，并通过 # 拼接参数，多参数用 & 连接：
 *   https://example.com/rename.js#provider=机场A&out=flag+zh&keeprate&clear&keep=IPLC+GPT&noCache
 *
 * 支持参数：
 *   in=            指定输入格式识别方式：zh(中文) | en(英文全称) | flag(国旗) | code(英文缩写)
 *                  支持用 + 组合指定优先级（如 in=zh+en）；省略时默认按 zh -> en -> flag -> code 识别
 *   out=           指定输出格式：zh(中文，默认) | en(英文全称) | code(英文缩写) | flag(国旗)
 *                  支持用 + 自由组合与排序（如 out=flag+zh、out=flag+en、out=flag+code、out=flag+zh+code）
 *   keepunmatched  保留未匹配到国家/地区的节点（默认不保留）
 *   provider=      添加机场名称前缀，自动使用 [] 框起来，如 provider=机场A -> [机场A]
 *   keep=          保留节点名中的自定义关键词，多个关键词用 + 连接（如 keep=IPLC+GPT+家宽）
 *                  也支持 "原词>新词" 替换写法（如 keep=GPT>AI+家宽）
 *   noCache        禁用缓存（Sub-Store 远程脚本缓存可通过 URL 附带 &noCache 或 #noCache 禁用；
 *                  脚本内部同时跳过正则编译缓存，保证每次执行状态完全独立）
 *   keeprate       保留非 1 倍率标识，统一输出为 0.1x / 0.2x / 1.5x / 2x 等格式
 *   clear          清理乱名、空名及套餐/到期/流量/官网/群等无效信息节点
 */

"use strict";

// ==================== 工具函数 ====================

function codeToFlag(code) {
  return String.fromCodePoint(
    0x1f1e6 + code.charCodeAt(0) - 65,
    0x1f1e6 + code.charCodeAt(1) - 65
  );
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeDecode(str) {
  if (typeof str !== "string") return "";
  try {
    return decodeURIComponent(str);
  } catch (_) {
    try {
      return decodeURI(str);
    } catch (__) {
      return str;
    }
  }
}

function getArg(args, name) {
  if (!args || typeof args !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(args, name)) return args[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(args)) {
    if (key.toLowerCase() === lower) return args[key];
  }
  return undefined;
}

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return defaultValue;
    if (/^(true|1|on|yes)$/i.test(trimmed)) return true;
    if (/^(false|0|off|no)$/i.test(trimmed)) return false;
    return defaultValue;
  }
  return Boolean(value);
}

const VALID_FORMATS = new Set(["zh", "en", "code", "flag"]);

function parseFormatList(value, defaultList) {
  if (typeof value !== "string" || !value.trim()) return defaultList;
  const list = [];
  // 兼容 '+'、',' 以及部分解析器将 '+' 转成空格的情况
  for (const part of safeDecode(value).split(/[+,\s]+/)) {
    const item = part.trim().toLowerCase();
    if (VALID_FORMATS.has(item) && !list.includes(item)) {
      list.push(item);
    }
  }
  return list.length > 0 ? list : defaultList;
}

function parseInModes(value) {
  return parseFormatList(value, ["zh", "en", "flag", "code"]);
}

function parseOutFields(value) {
  return parseFormatList(value, ["zh"]);
}

function parseProvider(value) {
  if (value === undefined || value === null || typeof value === "boolean") return "";
  const raw = safeDecode(String(value)).trim();
  if (!raw) return "";
  // 避免用户已自带外层 [] 时产生 [[name]]
  if (/^\[[^[\]]+\]$/.test(raw)) return raw;
  return `[${raw}]`;
}

function parseKeepRules(value) {
  if (value === undefined || value === null || typeof value === "boolean") return [];
  const raw = String(value);
  if (!raw.trim()) return [];
  // 优先按原始 '+' 拆分（允许关键词本身以 %2B 传入，如 Disney%2B）
  const segments = raw.includes("+") ? raw.split("+") : safeDecode(raw).split("+");
  const rules = [];
  const seenPairs = new Set();
  for (const seg of segments) {
    const item = safeDecode(seg).trim();
    if (!item) continue;
    let from = item;
    let to = item;
    const arrowIdx = item.indexOf(">");
    if (arrowIdx !== -1) {
      from = item.slice(0, arrowIdx).trim();
      to = item.slice(arrowIdx + 1).trim() || from;
    }
    if (!from) continue;

    const pairKey = `${from.toLowerCase()}\0${to}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    const escaped = escapeRegExp(from);
    const leftBoundary = /^[A-Za-z]/.test(from)
      ? "(?:^|[^A-Za-z])"
      : /^[0-9]/.test(from)
        ? "(?:^|[^0-9])"
        : "";
    const rightBoundary = /[A-Za-z]$/.test(from)
      ? "(?=$|[^A-Za-z])"
      : /[0-9]$/.test(from)
        ? "(?=$|[^0-9])"
        : "";
    const primaryReg = new RegExp(`${leftBoundary}${escaped}${rightBoundary}`, "i");

    // 针对全大写英文缩写（如 GPT / AI），额外允许匹配驼峰写法（ChatGPT / OpenAI），同时避免误伤 Taiwan 等小写片段
    const camelReg =
      /^[A-Z]{2,}$/.test(from)
        ? new RegExp(`(?:^|[^A-Z])${escaped}(?=$|[^A-Za-z])`)
        : null;

    rules.push({ from, to, primaryReg, camelReg });
  }
  return rules;
}

function transit(suffix, prefixes = "深沪滬呼京广廣杭中粤粵") {
  return prefixes.split("").map((p) => p + suffix);
}

// ==================== 清理规则 ====================

const INVALID_ZH_REG =
  /套餐|到期|过期|過期|已用|剩余|剩餘|有效|版本|失联|失聯|官网|官網|官方|网址|網址|网站|網站|官址|备用|備用|客服|获取|獲取|订阅|訂閱|流量|下次|联系|聯繫|邮箱|郵箱|工单|工單|学术研究|學術研究|拉取|重置|公告|通知|更新|频道|頻道|导航|導航|发布页|發布頁|永久域名|邀请|邀請|返利|教程|客户端|客戶端|说明|說明|测试|測試|群(?!岛|島)/;

const INVALID_EN_REG =
  /(?:^|[^A-Za-z])(?:expire|expired|used|total|traffic|remaining|left|valid|official|website|backup|group|support|subscription|next|contact|email|ticket|notice|reset|renew|plan|quota|domain|channel|telegram|test)(?=$|[^A-Za-z])/i;

const INVALID_MISC_REG = /https?:\/\/|www\.|⏳|📅/i;

function isInvalidNodeName(name) {
  if (typeof name !== "string") return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  // 纯符号/空白的乱名节点（不含任何汉字、字母、数字或国旗）
  if (!/[\u4e00-\u9fa5A-Za-z0-9\uD83C]/.test(trimmed)) return true;
  return (
    INVALID_ZH_REG.test(trimmed) ||
    INVALID_EN_REG.test(trimmed) ||
    INVALID_MISC_REG.test(trimmed)
  );
}

// ==================== 倍率提取 ====================

const SUPERSCRIPT_DIGIT_MAP = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
  "·": ".",
  "‧": ".",
  "˙": ".",
  "⋅": ".",
  ".": ".",
};

const RATE_SUPER_PREFIX_REG = /ˣ([⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:[·‧˙⋅.][⁰¹²³⁴⁵⁶⁷⁸⁹]+)?)/;
const RATE_SUPER_SUFFIX_REG = /([⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:[·‧˙⋅.][⁰¹²³⁴⁵⁶⁷⁸⁹]+)?)ˣ/;
const RATE_CN_PREFIX_REG = /倍率\s*[:：]?\s*(\d+(?:\.\d+)?)/;
// x/X/× 后缀要求紧贴数字（避免把 "01 ×2" / "01 × 2" 的序号 01 误当作倍率 1），倍/倍率允许空格
const RATE_SUFFIX_REG = /(?:^|[^A-Za-z0-9.])(\d+(?:\.\d+)?)(?:\s*(?:倍率|倍)|[×xX](?=$|[^A-Za-z0-9]))/;
const RATE_TIMES_PREFIX_REG = /(?:^|[^A-Za-z0-9.])×\s*(\d+(?:\.\d+)?)(?=$|[^A-Za-z0-9])/;
// x/X 前缀要求非字母开头且不把 x01/x02 这类前导零序号误判为倍率
const RATE_X_PREFIX_REG = /(?:^|[^A-Za-z0-9.])[xX]\s*((?:0\.\d+|[1-9]\d*(?:\.\d+)?))(?=$|[^A-Za-z0-9])/;

function decodeSuperscriptNum(str) {
  let out = "";
  for (const ch of str) {
    out += SUPERSCRIPT_DIGIT_MAP[ch] || "";
  }
  return out;
}

function formatRate(numStr) {
  const n = Number(numStr);
  if (!Number.isFinite(n) || n <= 0 || n === 1 || n > 100) return "";
  return `${n}x`;
}

function extractRate(name) {
  if (!name) return "";
  let m, res;

  m = RATE_SUPER_PREFIX_REG.exec(name) || RATE_SUPER_SUFFIX_REG.exec(name);
  if (m && (res = formatRate(decodeSuperscriptNum(m[1])))) return res;

  m = RATE_CN_PREFIX_REG.exec(name);
  if (m && (res = formatRate(m[1]))) return res;

  m = RATE_SUFFIX_REG.exec(name);
  if (m && (res = formatRate(m[1]))) return res;

  m = RATE_TIMES_PREFIX_REG.exec(name);
  if (m && (res = formatRate(m[1]))) return res;

  m = RATE_X_PREFIX_REG.exec(name);
  if (m && (res = formatRate(m[1]))) return res;

  return "";
}

// ==================== 国家/地区数据表（按常用代理地区优先排序） ====================
// 每项格式: [code, zh, en, zhAliases?, enAliases?, codeAliases?]
// flag 由 code 自动派生；zh / en / code 本身会自动加入对应识别表，无需重复书写

const RAW_COUNTRIES = [
  // ---- 高频代理地区 ----
  [
    "HK",
    "香港",
    "Hong Kong",
    ["港岛", "港島", "香港岛", "九龙", "九龍", "沙田", "荃湾", "荃灣", "将军澳", "將軍澳", "葵涌", ...transit("港", "深沪滬呼京广廣杭中粤粵莞珠")],
    [],
    ["HKG"],
  ],
  [
    "US",
    "美国",
    "United States",
    [
      "美國", "美西", "美东", "美東", "美中", "西海岸", "东海岸", "東海岸",
      "洛杉矶", "洛杉磯", "圣何塞", "聖何塞", "圣荷西", "聖荷西", "圣克拉拉", "聖克拉拉",
      "弗里蒙特", "硅谷", "矽谷", "西雅图", "西雅圖", "旧金山", "舊金山", "三藩市", "三藩",
      "达拉斯", "達拉斯", "芝加哥", "纽约", "紐約", "阿什本", "凤凰城", "鳳凰城",
      "亚特兰大", "亞特蘭大", "迈阿密", "邁阿密", "波特兰", "波特蘭", "俄勒冈", "俄勒岡",
      "奥勒冈", "奧勒岡", "哥伦布", "哥倫布", "密歇根", "拉斯维加斯", "盐湖城", "丹佛",
      "休斯顿", "休士頓", "奥斯汀", "奧斯汀", "波士顿", "波士頓", "华盛顿", "華盛頓",
      "弗吉尼亚", "弗吉尼亞", "新泽西", "新澤西", "水牛城", "夏威夷", "檀香山", "费城", "費城",
      "堪萨斯",
      ...transit("美"),
    ],
    [
      "America", "Los Angeles", "San Jose", "Silicon Valley", "Seattle", "San Francisco",
      "Dallas", "Chicago", "New York", "Ashburn", "Phoenix", "Atlanta", "Miami",
      "Portland", "Oregon", "Virginia", "Washington", "Columbus", "Michigan",
      "Las Vegas", "Denver", "Houston", "Austin", "Boston", "New Jersey", "California",
      "Texas", "Santa Clara", "Fremont", "Buffalo", "Salt Lake City", "Newark",
      "Piscataway", "Reston", "Manassas", "Secaucus", "San Diego", "Minneapolis",
      "Kansas", "Hawaii", "Honolulu", "Philadelphia",
    ],
    ["USA", "LAX", "SJC", "SFO", "SEA", "DFW", "ORD", "JFK", "EWR", "IAD", "MIA", "ATL"],
  ],
  [
    "JP",
    "日本",
    "Japan",
    [
      "东京", "東京", "大阪", "大坂", "名古屋", "福冈", "福岡", "札幌", "埼玉", "冲绳", "沖繩",
      "神户", "神戶", "千叶", "千葉", "横滨", "橫濱", "京都", "关西", "關西", "关东", "關東",
      ...transit("日", "深沪滬呼京广廣杭中辽遼粤粵"),
    ],
    ["Tokyo", "Osaka", "Nagoya", "Fukuoka", "Sapporo", "Saitama", "Okinawa", "Kobe", "Yokohama", "Kyoto", "Chiba", "Kansai"],
    ["NRT", "HND", "KIX"],
  ],
  [
    "SG",
    "新加坡",
    "Singapore",
    ["狮城", "獅城", "星加坡", "星洲", "星国", "星國", ...transit("新", "深沪滬呼京广廣杭粤粵")],
    [],
    ["SIN"],
  ],
  [
    "TW",
    "台湾",
    "Taiwan",
    [
      "臺灣", "台北", "臺北", "新北", "新台", "桃园", "桃園", "新竹",
      "台中", "臺中", "台南", "臺南", "高雄", "彰化", "花莲", "花蓮", "苗栗",
      ...transit("台", "深沪滬呼京广廣杭粤粵"),
    ],
    ["Taipei", "New Taipei", "Taoyuan", "Hsinchu", "Taichung", "Tainan", "Kaohsiung", "Changhua", "HiNet"],
    ["TPE"],
  ],
  [
    "KR",
    "韩国",
    "South Korea",
    [
      "韓國", "南韩", "南韓", "首尔", "首爾", "汉城", "漢城", "釜山", "仁川", "春川", "大田", "光州", "大邱", "水原",
      ...transit("韩", "深沪滬呼京广廣杭中辽遼"),
    ],
    ["Korea", "Seoul", "Busan", "Incheon", "Inchon", "Chuncheon", "Daejeon", "Gwangju", "Daegu", "Suwon"],
    ["ROK", "ICN"],
  ],
  [
    "GB",
    "英国",
    "United Kingdom",
    [
      "英國", "伦敦", "倫敦", "曼彻斯特", "曼徹斯特", "伯明翰", "格拉斯哥", "考文垂", "爱丁堡", "愛丁堡",
      ...transit("英", "深沪滬呼京广廣杭"),
    ],
    ["Great Britain", "Britain", "England", "London", "Manchester", "Birmingham", "Glasgow", "Coventry", "Edinburgh", "Milton Keynes", "Maidenhead", "Slough"],
    ["UK", "LHR"],
  ],
  [
    "DE",
    "德国",
    "Germany",
    [
      "德國", "德意志", "法兰克福", "法蘭克福", "法福", "柏林", "慕尼黑", "杜塞尔多夫", "杜塞爾多夫", "纽伦堡", "紐倫堡", "汉堡", "漢堡",
      ...transit("德", "深沪滬呼京广廣杭"),
    ],
    ["Deutschland", "Frankfurt", "Berlin", "Munich", "Düsseldorf", "Dusseldorf", "Nuremberg", "Nürnberg", "Nurnberg", "Hamburg", "Falkenstein", "Duisburg"],
    ["FRA"],
  ],
  [
    "FR",
    "法国",
    "France",
    ["法國", "巴黎", "马赛", "馬賽", "斯特拉斯堡", "史特拉斯堡", "里昂"],
    ["Paris", "Marseille", "Strasbourg", "Strassbourg", "Lyon", "Gravelines", "Roubaix"],
    ["CDG"],
  ],
  [
    "NL",
    "荷兰",
    "Netherlands",
    ["荷蘭", "阿姆斯特丹", "鹿特丹"],
    ["Holland", "Amsterdam", "Rotterdam", "Eygelshoven"],
    ["AMS"],
  ],
  [
    "CA",
    "加拿大",
    "Canada",
    ["多伦多", "多倫多", "温哥华", "溫哥華", "蒙特利尔", "蒙特婁", "卡尔加里", "卡爾加里", "渥太华", "渥太華"],
    ["Toronto", "Vancouver", "Montreal", "Calgary", "Ottawa", "Beauharnois"],
    ["YYZ", "YVR"],
  ],
  [
    "AU",
    "澳大利亚",
    "Australia",
    [
      "澳大利亞", "澳洲", "土澳", "墨尔本", "墨爾本", "悉尼", "雪梨", "布里斯班", "布里斯本", "珀斯", "阿德莱德", "堪培拉",
      ...transit("澳", "深沪滬呼京广廣杭"),
    ],
    ["Melbourne", "Sydney", "Brisbane", "Perth", "Adelaide", "Canberra"],
    ["SYD", "MEL"],
  ],
  [
    "RU",
    "俄罗斯",
    "Russia",
    ["俄羅斯", "俄国", "俄國", "莫斯科", "圣彼得堡", "聖彼得堡", "新西伯利亚", "新西伯利亞", "伯力", "哈巴罗夫斯克", "海参崴", "符拉迪沃斯托克"],
    ["Moscow", "Saint Petersburg", "St. Petersburg", "Novosibirsk", "Khabarovsk", "Vladivostok"],
  ],
  [
    "IN",
    "印度",
    "India",
    ["孟买", "孟買", "德里", "班加罗尔", "班加羅爾", "加尔各答", "加爾各答", "钦奈", "清奈", "欽奈", "海得拉巴", "浦那"],
    ["Mumbai", "Delhi", "Bangalore", "Bengaluru", "Kolkata", "Chennai", "Hyderabad", "Pune"],
    ["BOM"],
  ],
  [
    "TR",
    "土耳其",
    "Turkey",
    ["伊斯坦布尔", "伊斯坦堡", "安卡拉"],
    ["Türkiye", "Turkiye", "Istanbul", "Ankara"],
    ["IST"],
  ],
  [
    "AE",
    "阿联酋",
    "United Arab Emirates",
    ["阿聯酋", "阿拉伯联合酋长国", "阿拉伯聯合大公國", "迪拜", "杜拜", "阿布扎比", "阿布达比", "阿布達比"],
    ["Dubai", "Abu Dhabi"],
    ["UAE", "DXB"],
  ],
  [
    "MY",
    "马来西亚",
    "Malaysia",
    ["馬來西亞", "马来", "馬來", "吉隆坡", "槟城", "檳城", "新山", "柔佛"],
    ["Malay", "Kuala Lumpur", "Penang", "Johor"],
    ["KUL"],
  ],
  [
    "ID",
    "印度尼西亚",
    "Indonesia",
    ["印度尼西亞", "印尼", "雅加达", "雅加達", "泗水", "巴厘", "峇里"],
    ["Jakarta", "Surabaya", "Bali"],
    ["CGK"],
  ],
  [
    "TH",
    "泰国",
    "Thailand",
    ["泰國", "曼谷", "清迈", "清邁", "普吉", "布吉"],
    ["Bangkok", "Chiang Mai", "Phuket"],
    ["BKK"],
  ],
  [
    "VN",
    "越南",
    "Vietnam",
    ["胡志明", "河内", "河內", "岘港", "峴港"],
    ["Viet Nam", "Ho Chi Minh", "Hanoi"],
    ["SGN"],
  ],
  [
    "PH",
    "菲律宾",
    "Philippines",
    ["菲律賓", "马尼拉", "馬尼拉"],
    ["Manila"],
    ["MNL"],
  ],
  [
    "MO",
    "澳门",
    "Macao",
    ["澳門"],
    ["Macau"],
  ],
  [
    "CH",
    "瑞士",
    "Switzerland",
    ["苏黎世", "蘇黎世", "日内瓦", "日內瓦"],
    ["Zurich", "Geneva"],
  ],
  [
    "IT",
    "意大利",
    "Italy",
    ["義大利", "米兰", "米蘭", "罗马", "羅馬"],
    ["Milan", "Rome"],
  ],
  [
    "ES",
    "西班牙",
    "Spain",
    ["马德里", "馬德里", "巴塞罗那", "巴塞隆納"],
    ["España", "Espana", "Madrid", "Barcelona"],
  ],
  [
    "PL",
    "波兰",
    "Poland",
    ["波蘭", "华沙", "華沙"],
    ["Polska", "Warsaw"],
  ],
  [
    "SE",
    "瑞典",
    "Sweden",
    ["斯德哥尔摩", "斯德哥爾摩"],
    ["Stockholm"],
  ],
  [
    "NO",
    "挪威",
    "Norway",
    ["奥斯陆", "奧斯陸"],
    ["Norge", "Oslo"],
  ],
  [
    "FI",
    "芬兰",
    "Finland",
    ["芬蘭", "赫尔辛基", "赫爾辛基"],
    ["Suomi", "Helsinki"],
  ],
  [
    "DK",
    "丹麦",
    "Denmark",
    ["丹麥", "哥本哈根"],
    ["Copenhagen"],
  ],
  [
    "IE",
    "爱尔兰",
    "Ireland",
    ["愛爾蘭", "都柏林"],
    ["Dublin"],
  ],
  [
    "AT",
    "奥地利",
    "Austria",
    ["奧地利", "维也纳", "維也納"],
    ["Vienna"],
  ],
  [
    "BE",
    "比利时",
    "Belgium",
    ["比利時", "布鲁塞尔", "布魯塞爾"],
    ["Brussels"],
  ],
  [
    "CZ",
    "捷克",
    "Czech Republic",
    ["捷克共和国", "捷克共和國", "布拉格"],
    ["Czechia", "Czech", "Prague"],
  ],
  [
    "PT",
    "葡萄牙",
    "Portugal",
    ["里斯本"],
    ["Lisbon"],
  ],
  [
    "GR",
    "希腊",
    "Greece",
    ["希臘", "雅典"],
    ["Hellas", "Athens"],
  ],
  [
    "HU",
    "匈牙利",
    "Hungary",
    ["布达佩斯", "布達佩斯"],
    ["Budapest"],
  ],
  [
    "UA",
    "乌克兰",
    "Ukraine",
    ["烏克蘭", "基辅", "基輔"],
    ["Kyiv", "Kiev"],
  ],
  [
    "NZ",
    "新西兰",
    "New Zealand",
    ["新西蘭", "紐西蘭", "奥克兰", "奧克蘭", "惠灵顿", "威靈頓", "惠靈頓"],
    ["Auckland", "Wellington"],
  ],
  [
    "BR",
    "巴西",
    "Brazil",
    ["圣保罗", "聖保羅", "里约", "里約"],
    ["São Paulo", "Sao Paulo"],
  ],
  [
    "AR",
    "阿根廷",
    "Argentina",
    ["布宜诺斯艾利斯"],
    ["Buenos Aires"],
  ],
  [
    "CL",
    "智利",
    "Chile",
    ["圣地亚哥", "聖地牙哥"],
    ["Santiago"],
  ],
  [
    "MX",
    "墨西哥",
    "Mexico",
    ["墨西哥城"],
  ],
  [
    "ZA",
    "南非",
    "South Africa",
    ["约翰内斯堡", "約翰尼斯堡", "开普敦", "開普敦"],
    ["Johannesburg", "Cape Town"],
    ["RSA"],
  ],
  [
    "IL",
    "以色列",
    "Israel",
    ["特拉维夫", "特拉維夫"],
    ["Tel Aviv"],
  ],
  [
    "SA",
    "沙特阿拉伯",
    "Saudi Arabia",
    ["沙特", "沙烏地阿拉伯", "沙烏地", "利雅得", "吉达"],
    ["Riyadh", "Jeddah"],
    ["KSA"],
  ],
  [
    "NG",
    "尼日利亚",
    "Nigeria",
    ["奈及利亞"],
  ],
  [
    "EG",
    "埃及",
    "Egypt",
  ],
  [
    "PK",
    "巴基斯坦",
    "Pakistan",
  ],
  [
    "KP",
    "朝鲜",
    "North Korea",
    ["朝鮮", "北韩", "北韓"],
    [],
    ["DPRK"],
  ],

  // ---- 其他国家与地区 ----
  ["AF", "阿富汗", "Afghanistan"],
  ["AX", "奥兰群岛", "Ahvenanmaa", ["奧蘭群島", "奥兰"], ["Åland Islands", "Aland Islands", "Åland"]],
  ["AL", "阿尔巴尼亚", "Albania", ["阿爾巴尼亞"]],
  ["DZ", "阿尔及利亚", "Algeria", ["阿爾及利亞"]],
  ["AD", "安道尔", "Andorra", ["安道爾"]],
  ["AO", "安哥拉", "Angola"],
  ["AQ", "南极", "Antarctica", ["南極", "南极洲", "南極洲"]],
  ["AM", "亚美尼亚", "Armenia", ["亞美尼亞"]],
  ["AZ", "阿塞拜疆", "Azerbaijan"],
  ["BH", "巴林", "Bahrain"],
  ["BD", "孟加拉国", "Bangladesh", ["孟加拉"]],
  ["BB", "巴巴多斯", "Barbados", ["巴貝多"]],
  ["BY", "白俄罗斯", "Belarus", ["白俄羅斯"]],
  ["BZ", "伯利兹", "Belize", ["貝里斯", "貝里茲"]],
  ["BJ", "贝宁", "Benin", ["貝寧"]],
  ["BM", "百慕达", "Bermuda", ["百慕達", "百慕大"]],
  ["BT", "不丹", "Bhutan"],
  ["BO", "玻利维亚", "Bolivia", ["玻利維亞"]],
  ["BA", "波斯尼亚和黑塞哥维那", "Bosnia and Herzegovina", ["波斯尼亞和黑塞哥維那", "波斯尼亚", "波斯尼亞", "波黑共和国", "波黑"], [], ["BiH"]],
  ["BW", "博茨瓦纳", "Botswana", ["波札那"]],
  ["VG", "英属维京群岛", "British Virgin Islands", ["英属维尔京群岛", "英属维京", "英屬維京群島", "英屬維爾京群島", "英屬維京"], [], ["BVI"]],
  ["BN", "文莱", "Brunei", ["文萊", "汶萊"]],
  ["BG", "保加利亚", "Bulgaria", ["保加利亞"]],
  ["BF", "布基纳法索", "Burkina Faso", ["布基納法索"]],
  ["BI", "布隆迪", "Burundi"],
  ["KH", "柬埔寨", "Cambodia", ["高棉"]],
  ["CM", "喀麦隆", "Cameroon", ["喀麥隆"]],
  ["CV", "佛得角", "Cabo Verde", ["維德角"], ["Cape Verde"]],
  ["KY", "开曼群岛", "Cayman Islands", ["开曼", "開曼群島", "開曼"], ["Caymans"]],
  ["CF", "中非共和国", "Central African Republic", ["中非"], [], ["CAR"]],
  ["TD", "乍得", "Chad", ["查德"]],
  ["CO", "哥伦比亚", "Colombia", ["哥倫比亞"]],
  ["KM", "科摩罗", "Comoros", ["葛摩"]],
  ["CG", "刚果(布)", "Congo-Brazzaville", ["刚果（布）", "刚果布", "剛果(布)", "剛果（布）", "剛果布"], ["Republic of the Congo"]],
  ["CD", "刚果(金)", "Congo-Kinshasa", ["刚果（金）", "刚果金", "剛果(金)", "剛果（金）", "剛果金"], ["Democratic Republic of the Congo"], ["DRC"]],
  ["CR", "哥斯达黎加", "Costa Rica", ["哥斯達黎加"]],
  ["CI", "科特迪瓦", "Côte d'Ivoire", ["象牙海岸"], ["Cote d'Ivoire", "Ivory Coast"]],
  ["HR", "克罗地亚", "Croatia", ["克羅地亞"]],
  ["CU", "古巴", "Cuba"],
  ["CW", "库拉索", "Curacao", ["庫拉索"], ["Curaçao"]],
  ["CY", "塞浦路斯", "Cyprus", ["賽普勒斯"]],
  ["DJ", "吉布提", "Djibouti", ["吉布地"]],
  ["DO", "多米尼加", "Dominican Republic", ["多米尼加共和国", "多米尼加共和國"], ["Dominican"]],
  ["EC", "厄瓜多尔", "Ecuador", ["厄瓜多爾"]],
  ["SV", "萨尔瓦多", "El Salvador", ["薩爾瓦多"], ["Salvador"]],
  ["GQ", "赤道几内亚", "Equatorial Guinea", ["赤道幾內亞"]],
  ["ER", "厄立特里亚", "Eritrea", ["厄利垂亞"]],
  ["EE", "爱沙尼亚", "Estonia", ["愛沙尼亞"]],
  ["SZ", "斯威士兰", "Eswatini", ["史瓦帝尼", "斯瓦帝尼"], ["Swaziland"]],
  ["ET", "埃塞俄比亚", "Ethiopia", ["埃塞俄比亞"]],
  ["FO", "法罗群岛", "Faroe Islands", ["法羅群島"], ["Faroe"]],
  ["FJ", "斐济", "Fiji", ["斐濟"]],
  ["GA", "加蓬", "Gabon"],
  ["GM", "冈比亚", "Gambia", ["岡比亞"]],
  ["GE", "格鲁吉亚", "Georgia", ["格魯吉亞"]],
  ["GH", "加纳", "Ghana", ["加納"]],
  ["GI", "直布罗陀", "Gibraltar", ["直布羅陀"]],
  ["GL", "格陵兰", "Greenland", ["格陵蘭"], ["Kalaallit Nunaat"]],
  ["GU", "关岛", "Guam", ["關島"], ["Guåhån"]],
  ["GT", "危地马拉", "Guatemala", ["瓜地馬拉"]],
  ["GN", "几内亚", "Guinea", ["幾內亞"]],
  ["GY", "圭亚那", "Guyana", ["圭亞那"]],
  ["HT", "海地", "Haiti"],
  ["HN", "洪都拉斯", "Honduras", ["宏都拉斯"]],
  ["IS", "冰岛", "Iceland", ["冰島"]],
  ["IR", "伊朗", "Iran", ["波斯"], ["Persia"]],
  ["IQ", "伊拉克", "Iraq"],
  ["IM", "马恩岛", "Isle of Man", ["馬恩島", "曼島"], ["Mann"]],
  ["JM", "牙买加", "Jamaica", ["牙買加"]],
  ["JO", "约旦", "Jordan", ["約旦"]],
  ["KZ", "哈萨克斯坦", "Kazakhstan", ["哈薩克斯坦", "哈萨克"], ["Kazakstan", "Kazakh"]],
  ["KE", "肯尼亚", "Kenya", ["肯尼亞"]],
  ["KW", "科威特", "Kuwait"],
  ["KG", "吉尔吉斯斯坦", "Kyrgyzstan", ["吉爾吉斯斯坦", "吉尔吉斯"], ["Kyrgyz"]],
  ["LA", "老挝", "Laos", ["老撾", "寮國"]],
  ["LV", "拉脱维亚", "Latvia", ["拉脫維亞"]],
  ["LB", "黎巴嫩", "Lebanon"],
  ["LS", "莱索托", "Lesotho", ["賴索托"]],
  ["LR", "利比里亚", "Liberia", ["賴比瑞亞"]],
  ["LY", "利比亚", "Libya", ["利比亞"]],
  ["LI", "列支敦士登", "Liechtenstein", [], ["Liechtensteins"]],
  ["LT", "立陶宛", "Lithuania"],
  ["LU", "卢森堡", "Luxembourg", ["盧森堡"]],
  ["MK", "北马其顿", "North Macedonia", ["北馬其頓", "马其顿", "馬其頓"], ["Macedonia"]],
  ["MG", "马达加斯加", "Madagascar", ["馬達加斯加"]],
  ["MW", "马拉维", "Malawi", ["馬拉維"]],
  ["MV", "马尔代夫", "Maldives", ["馬爾地夫"]],
  ["ML", "马里", "Mali", ["馬利"]],
  ["MT", "马耳他", "Malta", ["馬耳他"]],
  ["MH", "马绍尔群岛", "Marshall Islands", ["馬紹爾群島"]],
  ["MR", "毛利塔尼亚", "Mauritania", ["毛里塔尼亚", "茅利塔尼亞"]],
  ["MU", "毛里求斯", "Mauritius", ["模里西斯", "毛里裘斯"]],
  ["FM", "密克罗尼西亚", "Micronesia", ["密克羅尼西亞"], ["Federated States of Micronesia"], ["FSM"]],
  ["MD", "摩尔多瓦", "Moldova", ["摩爾多瓦"]],
  ["MC", "摩纳哥", "Monaco", ["摩納哥"]],
  ["MN", "蒙古", "Mongolia"],
  ["ME", "黑山", "Montenegro", ["黑山共和国", "蒙特内格罗", "蒙特內哥羅"], ["Crna Gora"]],
  ["MA", "摩洛哥", "Morocco"],
  ["MZ", "莫桑比克", "Mozambique", ["莫三比克"]],
  ["MM", "缅甸", "Myanmar", ["緬甸"], ["Myanmar(Burma)", "Burma"]],
  ["NA", "纳米比亚", "Namibia", ["納米比亞"]],
  ["NP", "尼泊尔", "Nepal", ["尼泊爾"]],
  ["NI", "尼加拉瓜", "Nicaragua"],
  ["NE", "尼日尔", "Niger", ["尼日爾"]],
  ["OM", "阿曼", "Oman"],
  ["PW", "帕劳", "Palau", ["帛琉"]],
  ["PS", "巴勒斯坦", "Palestine"],
  ["PA", "巴拿马", "Panama", ["巴拿馬"]],
  ["PG", "巴布亚新几内亚", "Papua New Guinea", ["巴布亞新幾內亞", "巴新"]],
  ["PY", "巴拉圭", "Paraguay"],
  ["PE", "秘鲁", "Peru", ["祕魯"]],
  ["PR", "波多黎各", "Puerto Rico"],
  ["QA", "卡塔尔", "Qatar", ["卡塔爾", "卡達"]],
  ["RE", "留尼汪", "Réunion", ["留尼旺"], ["Reunion"]],
  ["RO", "罗马尼亚", "Romania", ["羅馬尼亞"]],
  ["RW", "卢旺达", "Rwanda", ["盧旺達"]],
  ["SM", "圣马力诺", "San Marino", ["聖馬利諾"]],
  ["KN", "圣基茨和尼维斯", "St Kitts and Nevis", ["聖基茨和尼維斯"], ["Saint Kitts and Nevis"]],
  ["LC", "圣卢西亚", "St Lucia", ["聖露西亞"], ["Saint Lucia"]],
  ["VC", "圣文森特和格林纳丁斯", "St Vincent and the Grenadines", ["圣文森特", "聖文森及格瑞那丁", "聖文森"], ["Saint Vincent and the Grenadines"]],
  ["SN", "塞内加尔", "Senegal", ["塞內加爾"]],
  ["RS", "塞尔维亚", "Serbia", ["塞爾維亞"]],
  ["SC", "塞舌尔", "Seychelles", ["塞舌爾", "塞席爾"]],
  ["SL", "塞拉利昂", "Sierra Leone"],
  ["SK", "斯洛伐克", "Slovakia"],
  ["SI", "斯洛文尼亚", "Slovenia", ["斯洛維尼亞"]],
  ["SB", "所罗门群岛", "Solomon Islands", ["所罗门", "所羅門群島", "所羅門"]],
  ["SO", "索马里", "Somalia", ["索馬利亞", "索馬里"]],
  ["SS", "南苏丹", "South Sudan", ["南蘇丹"]],
  ["LK", "斯里兰卡", "Sri Lanka", ["斯里蘭卡", "锡兰", "錫蘭"], ["Ceylon"]],
  ["SD", "苏丹", "Sudan", ["蘇丹"]],
  ["SR", "苏里南", "Suriname", ["蘇里南", "蘇利南"]],
  ["SY", "叙利亚", "Syria", ["敘利亞"]],
  ["TJ", "塔吉克斯坦", "Tajikistan", ["塔吉克"], ["Tajikstan"]],
  ["TZ", "坦桑尼亚", "Tanzania", ["坦尚尼亞"]],
  ["TL", "东帝汶", "Timor-Leste", ["東帝汶"], ["East Timor"]],
  ["TG", "多哥", "Togo"],
  ["TO", "汤加", "Tonga", ["東加"]],
  ["TT", "特立尼达和多巴哥", "Trinidad and Tobago", ["千里達及托巴哥", "千托"]],
  ["TN", "突尼斯", "Tunisia", ["突尼西亞"]],
  ["TM", "土库曼斯坦", "Turkmenistan", ["土库曼", "土庫曼斯坦", "土庫曼"]],
  ["VI", "美属维京群岛", "U.S. Virgin Islands", ["美属维尔京群岛", "美属维京", "美屬維京群島", "美屬維京"], [], ["USVI"]],
  ["UG", "乌干达", "Uganda", ["烏干達"]],
  ["UY", "乌拉圭", "Uruguay", ["烏拉圭"]],
  ["UZ", "乌兹别克斯坦", "Uzbekistan", ["乌兹别克", "烏茲別克斯坦", "烏茲別克"], ["Uzbek"]],
  ["VU", "瓦努阿图", "Vanuatu", ["萬那杜"]],
  ["VA", "梵蒂冈", "Vatican", ["梵蒂岡"], ["Holy See"]],
  ["VE", "委内瑞拉", "Venezuela", ["委內瑞拉"]],
  ["EH", "西撒哈拉", "Western Sahara"],
  ["YE", "也门", "Yemen", ["也門", "葉門"]],
  ["ZM", "赞比亚", "Zambia", ["尚比亞", "贊比亞"]],
  ["ZW", "津巴布韦", "Zimbabwe", ["津巴布韋", "辛巴威"]],
];

// 仅以下无歧义的常用国家代码允许小写/首字母大写识别，其余代码（含所有 IATA 机场码及 in/my/id/sea 等英文词）均要求全大写
const LOWERCASE_ALLOWED_CODES = new Set([
  "HK", "TW", "JP", "SG", "US", "USA", "KR", "GB", "UK", "DE", "FR", "NL",
  "CA", "AU", "RU", "TR", "AE", "UAE", "TH", "VN", "PH", "MO", "CH", "PL",
  "UA", "NZ", "BR", "MX", "ZA", "IL", "CZ", "DK", "FI", "GR", "HU", "IE",
  "LU", "RO", "RS", "SK", "SI", "BG", "HR", "EE", "LV", "LT", "CY", "MT",
  "AR", "CL", "CO", "EC", "UY", "VE", "EG", "NG", "PK", "BD", "LK", "NP",
  "KH", "KZ", "UZ", "GE", "AZ", "QA", "KW", "BH", "SA", "IR", "IQ", "JO",
  "KE", "MA", "TN", "DZ", "BIH",
]);

// 与常见代理术语冲突的代码不参与 code 输入识别（对应国家仍可通过中文、英文全称或国旗识别，且 out=code 正常输出）
const PROXY_JARGON_CODES = new Set(["SS", "CF", "TG", "BT", "PT", "LB"]);

// 中文匹配前屏蔽易触发二字子串误判的干扰词（如 上海地区->海地、内蒙古->蒙古、北京日落->京日）
const ZH_NOISE_REG =
  /内蒙古|(?:上|沿|南|出|滨|濱|濒|瀕|临|臨|环|環)海|北京|南京|平台|平臺|后台|後臺|电台|電臺/g;

const FLAG_PAIR_REG = /\uD83C[\uDDE6-\uDDFF]\uD83C[\uDDE6-\uDDFF]/g;
const DATA_UNIT_REG = /\d+(?:\.\d+)?\s*[GMKT]B(?=$|[^A-Za-z])/gi;
const DOTTED_CODE_REG = /(^|[^A-Za-z])(U\.S\.A\.?|U\.S\.|U\.K\.)(?=$|[^A-Za-z])/gi;
const ASCII_TOKEN_REG = /[A-Za-z]+/g;
const EMBY_TEXT_REG = /(?:^|[^A-Za-z])emby(?=$|[^A-Za-z])/i;
const EMBY_COUNTRY = {
  code: "Emby",
  flag: "🎬",
  zh: "Emby",
  en: "Emby",
  priority: RAW_COUNTRIES.length,
  isSpecial: true,
};

// ==================== 预编译高性能匹配引擎 ====================

function normalizeEnKey(str) {
  return str.toLowerCase().replace(/[\s._-]+/g, "");
}

function buildEnPattern(str) {
  // 允许英文词之间匹配空格、连字符、下划线、点或紧凑连写（如 HongKong / SouthAfrica）
  return str
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map(escapeRegExp)
    .join("[\\s._-]*");
}

function buildMatchers() {
  const flagMap = new Map();
  const zhMap = new Map();
  const enMap = new Map();
  const codeMap = new Map(); // UPPER_CODE -> country

  const zhKeys = [];
  const enPatterns = [];
  const seenEnPats = new Set();

  for (let i = 0; i < RAW_COUNTRIES.length; i++) {
    const [code, zh, en, zhAliases = [], enAliases = [], codeAliases = []] = RAW_COUNTRIES[i];
    const inputFlag = codeToFlag(code);
    // 台湾地区输出国旗统一使用 🇨🇳，输入仍保持识别 🇹🇼
    const flag = code === "TW" ? "🇨🇳" : inputFlag;
    const country = { code, flag, zh, en, priority: i };

    flagMap.set(inputFlag, country);

    // 注册中文词条
    for (const term of [zh, ...zhAliases]) {
      if (term && !zhMap.has(term)) {
        zhMap.set(term, country);
        zhKeys.push(term);
      }
    }

    // 注册英文全称与城市别名
    for (const term of [en, ...enAliases]) {
      if (!term) continue;
      const key = normalizeEnKey(term);
      if (!key) continue;
      if (!enMap.has(key)) enMap.set(key, country);
      const pat = buildEnPattern(term);
      const patLower = pat.toLowerCase();
      if (!seenEnPats.has(patLower)) {
        seenEnPats.add(patLower);
        enPatterns.push({ len: term.length, pat });
      }
    }

    // 注册英文缩写/代码（跳过易与代理术语冲突的代码，避免 SS/CF/TG/BT/PT/LB 误判）
    for (const alias of [code, ...codeAliases]) {
      const upper = alias.toUpperCase();
      if (upper && !PROXY_JARGON_CODES.has(upper) && !codeMap.has(upper)) {
        codeMap.set(upper, country);
      }
    }
  }

  // 按长度降序编译，彻底消除子串误匹配（如 印度尼西亚/印度、白俄罗斯/俄罗斯、索马里/马里、巴布亚新几内亚/几内亚、North Korea/Korea）
  zhKeys.sort((a, b) => b.length - a.length);
  const zhReg = new RegExp(zhKeys.map(escapeRegExp).join("|"));

  enPatterns.sort((a, b) => b.len - a.len);
  const enReg = new RegExp(
    `(?:^|[^A-Za-z])(${enPatterns.map((item) => item.pat).join("|")})(?=$|[^A-Za-z])`,
    "i"
  );

  function matchZh(name) {
    const cleaned = name.replace(ZH_NOISE_REG, " ");
    const m = zhReg.exec(cleaned);
    return m ? zhMap.get(m[0]) || null : null;
  }

  function matchFlag(name) {
    FLAG_PAIR_REG.lastIndex = 0;
    let m;
    while ((m = FLAG_PAIR_REG.exec(name)) !== null) {
      const found = flagMap.get(m[0]);
      if (found) return found;
    }
    return null;
  }

  function matchEn(name) {
    const m = enReg.exec(name);
    return m ? enMap.get(normalizeEnKey(m[1])) || null : null;
  }

  function matchCode(name) {
    // 排除流量单位如 100GB / 50GB，防止误匹配英国 GB；同时兼容 U.S. / U.S.A. / U.K.
    let cleaned = name.replace(DATA_UNIT_REG, " ");
    if (cleaned.includes(".")) {
      cleaned = cleaned.replace(
        DOTTED_CODE_REG,
        (_, pre, abbr) => `${pre}${abbr.replace(/\./g, "")}`
      );
    }
    let bestUpper = null;
    let bestLower = null;

    ASCII_TOKEN_REG.lastIndex = 0;
    let m;
    while ((m = ASCII_TOKEN_REG.exec(cleaned)) !== null) {
      const token = m[0];
      if (token.length < 2 || token.length > 4) continue;
      const upper = token.toUpperCase();
      const country = codeMap.get(upper);
      if (!country) continue;

      if (token === upper) {
        if (!bestUpper || country.priority < bestUpper.priority) {
          bestUpper = country;
        }
      } else if (LOWERCASE_ALLOWED_CODES.has(upper)) {
        if (!bestLower || country.priority < bestLower.priority) {
          bestLower = country;
        }
      }
    }
    return bestUpper || bestLower || null;
  }

  return { zh: matchZh, flag: matchFlag, en: matchEn, code: matchCode };
}

let cachedMatchers = null;

function getMatchers(noCache) {
  if (noCache) return buildMatchers();
  if (!cachedMatchers) cachedMatchers = buildMatchers();
  return cachedMatchers;
}

function matchCountry(name, modes, matchers) {
  let wantEmbyText = false;
  let wantEmbyFlag = false;
  for (const mode of modes) {
    const fn = matchers[mode];
    if (!fn) continue;
    const found = fn(name);
    if (found) return found;
    if (mode === "flag") wantEmbyFlag = true;
    else wantEmbyText = true;
  }
  if (wantEmbyText && EMBY_TEXT_REG.test(name)) return EMBY_COUNTRY;
  if (wantEmbyFlag && name.includes(EMBY_COUNTRY.flag)) return EMBY_COUNTRY;
  return null;
}

function matchCustomLabels(name, keepRules) {
  if (!keepRules.length) return { labels: [], order: [] };
  const labels = [];
  const order = [];
  const seen = new Set();
  for (let i = 0; i < keepRules.length; i++) {
    const rule = keepRules[i];
    if (seen.has(rule.to)) continue;
    if (rule.primaryReg.test(name) || (rule.camelReg && rule.camelReg.test(name))) {
      labels.push(rule.to);
      order.push(i);
      seen.add(rule.to);
    }
  }
  return { labels, order };
}

function compareOrderArrays(a, b) {
  // 有 keep 字段的按 keep= 输入顺序优先排序，无自定义词分组（空数组）排在同国家最后
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// ==================== Sub-Store 主入口 ====================

function operator(proxies) {
  if (!Array.isArray(proxies) || proxies.length === 0) return proxies;

  const args = typeof $arguments !== "undefined" && $arguments ? $arguments : {};
  const inModes = parseInModes(getArg(args, "in"));
  const outFields = parseOutFields(getArg(args, "out"));
  const keepUnmatched = parseBool(getArg(args, "keepunmatched"), false);
  const providerTag = parseProvider(getArg(args, "provider"));
  const keepRules = parseKeepRules(getArg(args, "keep"));
  const noCache = parseBool(getArg(args, "noCache"), false);
  const keepRate = parseBool(getArg(args, "keeprate"), false);
  const clearInvalid = parseBool(getArg(args, "clear"), false);

  const matchers = getMatchers(noCache);
  const embyOutLower = new Set(
    outFields.map((f) => (EMBY_COUNTRY[f] ? EMBY_COUNTRY[f].toLowerCase() : ""))
  );

  // 按「国家 -> 自定义保留分组」收集已匹配节点（同国家下不同自定义保留各自从 01 起编号）
  const countryGroups = new Map();
  const unmatchedProxies = [];

  for (const proxy of proxies) {
    if (!proxy || typeof proxy !== "object") continue;
    const rawName = typeof proxy.name === "string" ? proxy.name : "";

    // 1. 清理乱名无效节点
    if (clearInvalid && isInvalidNodeName(rawName)) continue;

    // 2. 识别国家/地区
    const country = matchCountry(rawName, inModes, matchers);
    if (!country) {
      if (keepUnmatched) {
        if (providerTag && !rawName.startsWith(providerTag)) {
          proxy.name = rawName ? `${providerTag} ${rawName}` : providerTag;
        }
        unmatchedProxies.push(proxy);
      }
      continue;
    }

    // 3. 提取自定义保留字段与倍率标识
    let customs = [];
    let customOrder = [];
    if (keepRules.length > 0) {
      const matched = matchCustomLabels(rawName, keepRules);
      if (country.isSpecial && matched.labels.length > 0) {
        for (let i = 0; i < matched.labels.length; i++) {
          if (!embyOutLower.has(matched.labels[i].toLowerCase())) {
            customs.push(matched.labels[i]);
            customOrder.push(matched.order[i]);
          }
        }
      } else {
        customs = matched.labels;
        customOrder = matched.order;
      }
    }
    const rate = keepRate ? extractRate(rawName) : "";
    const customKey = customs.join("\0");

    let countryEntry = countryGroups.get(country.code);
    if (!countryEntry) {
      countryEntry = { priority: country.priority, subGroups: new Map() };
      countryGroups.set(country.code, countryEntry);
    }
    let group = countryEntry.subGroups.get(customKey);
    if (!group) {
      group = { country, customs, customOrder, items: [] };
      countryEntry.subGroups.set(customKey, group);
    }
    group.items.push({ proxy, rate });
  }

  // 4. 按国家数据表顺序（Emby 在最后）及同国家内「keep= 字段优先、无后缀放最后」输出
  const result = [];
  const sortedCountries = Array.from(countryGroups.values()).sort(
    (a, b) => a.priority - b.priority
  );

  for (const { subGroups } of sortedCountries) {
    const sortedSubGroups = Array.from(subGroups.values()).sort((a, b) =>
      compareOrderArrays(a.customOrder, b.customOrder)
    );
    for (const { country, customs, items } of sortedSubGroups) {
      const prefixParts = [];
      if (providerTag) prefixParts.push(providerTag);
      const emittedOut = new Set();
      for (const field of outFields) {
        const val = country[field];
        if (val && !emittedOut.has(val)) {
          prefixParts.push(val);
          emittedOut.add(val);
        }
      }
      if (customs.length > 0) prefixParts.push(customs.join(" "));
      const prefix = prefixParts.join(" ");

      for (let i = 0; i < items.length; i++) {
        const { proxy, rate } = items[i];
        const seq = i < 9 ? `0${i + 1}` : `${i + 1}`;
        proxy.name = rate ? `${prefix} ${seq} ${rate}` : `${prefix} ${seq}`;
        result.push(proxy);
      }
    }
  }

  return unmatchedProxies.length > 0 ? result.concat(unmatchedProxies) : result;
}
