// 只在本地开发看样子时用：假装插件在 Temu 读过几次，造一些成本表、核价、报活动、加速和售后记录。
type Engine = { call: (path: string, body?: unknown) => Promise<any> };

const names = ["猫咪硅胶杯垫", "复古黄铜钥匙扣", "北欧陶瓷花瓶", "宠物自动饮水机", "桌面收纳盒三件套", "防水旅行洗漱包", "儿童卡通雨伞", "LED 小夜灯", "厨房硅胶铲", "车载手机支架", "瑜伽弹力带", "不锈钢保温杯"];

export async function seedDemo(engine: Engine) {
  await engine.call("rules.save", {
    pricing: { minProfit: 5, maxRetries: 3, costItems: [{ name: "包装费", kind: "fixed", value: 1 }, { name: "头程运费", kind: "per_kg", value: 18 }] },
    activity: { mode: "profit", minProfit: 3, raiseToFloor: true },
    flow: null,
  });
  const items = names.flatMap((name, index) => {
    const spuId = String(60000 + index);
    return [0, 1].map((n) => ({
      priceOrderId: String(80000 + index),
      rawPriceOrderId: 80000 + index,
      times: 0,
      spuId,
      productName: name,
      imageUrl: `https://picsum.photos/seed/${index}/80`,
      skuId: `${spuId}${n}`,
      rawSkuId: Number(`${spuId}${n}`),
      skuCode: `SKU-${index}-${n}`,
      skuSpec: n ? "蓝色" : "红色",
      supplierPrice: 30 + index,
      suggestSupplyPrice: 14 + index * 2,
      siteId: index % 3 ? "100" : "101",
      siteName: index % 3 ? "美国站" : "英国站",
    }));
  });
  await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "100001", storeName: "演示小店", items });
  await engine.call("costs.save", {
    changes: names.slice(0, 8).map((_, index) => ({ id: String(60000 + index), price: 6 + index, weight: 80 + index * 30 })),
  });
  const preview = await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "100001", storeName: "演示小店", items });
  const plan = await engine.call("/api/saas/plugin/temu-pricing/plan", { previewFingerprint: preview.preview.fingerprint });
  await engine.call("/api/saas/plugin/temu-pricing/result", {
    jobId: plan.jobId,
    success: true,
    result: { appliedIds: plan.decisions.map((d: any) => d.id), pendingIds: [], unknownIds: [] },
  });
  await engine.call("/api/saas/plugin/temu-after-sales/result", {
    mallId: "100001",
    storeName: "演示小店",
    items: [
      { id: "AS1", parentSn: "P1", productName: names[0], spuId: "60000", skuId: "600000", statusText: "待处理", reason: "质量问题", appliedAt: new Date().toISOString(), quantity: 1, siteName: "美国" },
      { id: "AS2", parentSn: "P2", productName: names[3], spuId: "60003", skuId: "600030", statusText: "已退款", reason: "与描述不符", appliedAt: new Date(Date.now() - 86400000).toISOString(), quantity: 2, refundAmount: 12.5, currency: "USD", amountRead: true, siteName: "美国" },
    ],
  });
  await addHistory(engine);
}

// 把上面那几条真记录复制到过去 30 天，图表才有东西看。全是演示用的假数。
async function addHistory(engine: Engine) {
  const file = await engine.call("data.export");
  const { pricing, activity, flow, afterSales } = file.data;
  const base = pricing.records;
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)];

  const history: any[] = [];
  for (let day = 1; day < 30; day += 1) {
    if (day % 7 === 3) continue;
    for (let n = 0; n < 5 + Math.floor(random() * 12); n += 1) {
      const from = pick(base) as any;
      const roll = random();
      const action = roll < 0.62 ? "agree" : roll < 0.87 ? "reprice" : "reject";
      const reviewProfit = action === "agree" ? from.profit + random() * 2 : action === "reprice" ? 2 : -1.5 - random() * 2;
      const reviewPrice = Number((from.cost + reviewProfit).toFixed(2));
      history.push({
        ...from, id: `demo-${day}-${n}`, at: at(day), priceOrderId: `9${day}${n}`, action, reviewPrice,
        reviewProfit: Number(reviewProfit.toFixed(2)), profit: Number((action === "reprice" ? 5 : reviewProfit).toFixed(2)),
        declaredPrice: action === "reprice" ? from.cost + 5 : reviewPrice,
      });
    }
  }
  pricing.records = [...base, ...history];
  pricing.recordStats = null;

  activity.records = Array.from({ length: 34 }, (_, n) => {
    const from = pick(base) as any;
    return {
      id: `demo-a${n}`, at: at(n % 28), localProductId: from.localProductId, mallId: from.mallId, storeName: from.storeName, activityKey: `act${n % 4}`, activityName: ["限时秒杀", "官方大促", "清仓甩卖", "周末特惠"][n % 4],
      productId: from.spuId, productName: from.productName, imageUrl: from.imageUrl, price: from.reviewPrice - 1, priceMax: from.reviewPrice - 1, profit: from.profit - 1, cost: from.cost,
      raised: n % 3 === 0, outcome: n % 11 === 5 ? "unverified" : n % 6 === 4 ? "ineligible" : "success", error: n % 6 === 4 ? "商品不符合活动条件" : "",
    };
  });
  // 第二个商品只在这一期开过加速，好比前后。
  const others = base.filter((item: any) => item.localProductId !== base[1].localProductId);
  flow.records = Array.from({ length: 15 }, (_, n) => {
    const from = (n === 1 ? base[1] : pick(others)) as any;
    return {
      id: `demo-f${n}`, at: at(n * 2), localProductId: from.localProductId, mallId: from.mallId, storeName: from.storeName, productId: from.spuId, siteName: "美国站", productName: from.productName, imageUrl: from.imageUrl,
      level: 1, days: 7, tier: from.reviewPrice - 0.5, current: from.reviewPrice, cost: from.cost, profit: from.profit - 0.5, outcome: n % 4 === 3 ? "blocked" : "success", error: n % 4 === 3 ? "档位价低于保底价" : "",
    };
  });
  const reasons = ["质量问题", "与描述不符", "尺寸不合适", "不想要了", "质量问题", "没收到货"];
  afterSales.records.push(...Array.from({ length: 26 }, (_, n) => {
    const from = pick(base) as any;
    return {
      id: `demo-s${n}`, localProductId: from.localProductId, parentSn: `DP${n}`, mallId: from.mallId, storeName: from.storeName, productName: from.productName, imageUrl: from.imageUrl, spuId: from.spuId, siteName: "美国",
      quantity: 1, refundAmount: 9.9, currency: "USD", amountRead: true, reason: pick(reasons), statusText: "已退款", status: "refunded", appliedAt: at(Math.floor(random() * 29)), updatedAt: at(0),
    };
  }));
  await engine.call("data.import", { file });
  // 有一个进价涨了，卖一件亏一件。隔一会儿再改，和成交记在同一毫秒就分不出先后。
  await new Promise((done) => setTimeout(done, 20));
  await engine.call("costs.save", { changes: [{ id: "60002", price: 26, weight: 140 }] });
  await addShop(engine, base);
}

// 演示用的店铺流量：12 个有记录的商品加一批没记录的，凑齐每一类「该管的商品」，再造 24 天走势。
async function addShop(engine: Engine, base: any[]) {
  const day = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const { mallId, storeName } = base[0];
  const row = (from: any, n: number, extra: object) => ({
    productId: from?.spuId || `60110${n}`, siteId: "100", siteName: "美国站", name: from?.productName || ["复古台灯", "桌面风扇", "帆布托特包", "磁吸手机支架", "折叠水杯", "硅胶锅铲三件套", "旅行压缩袋", "猫抓板"][n % 8],
    imageUrl: from?.imageUrl || base[n % base.length].imageUrl, listedAt: Date.now() - (n * 9 + 6) * 86400000, onSale: true, limited: false, ...extra,
  });
  const rows = [
    row(base[0], 0, { exposure: 8420, clicks: 236, carts: 31, orders: 9, pieces: 11, expRel: 0.18 }),
    row(base[1], 1, { exposure: 5130, clicks: 148, carts: 19, orders: 5, pieces: 5, expRel: 1.4 }),
    row(base[2], 2, { exposure: 2980, clicks: 77, carts: 9, orders: 3, pieces: 3, expRel: -0.12 }),
    row(null, 3, { exposure: 2240, clicks: 61, carts: 7, orders: 2, pieces: 2, expRel: 0.3 }),
    row(base[3], 4, { exposure: 3010, clicks: 64, carts: 13, orders: 0, expRel: -0.05 }),
    row(base[4], 5, { exposure: 2150, clicks: 45, carts: 1, orders: 0, expRel: 0.2 }),
    row(null, 6, { exposure: 1670, clicks: 33, carts: 4, orders: 0, expRel: 0.1 }),
    row(base[5], 7, { exposure: 332, clicks: 6, carts: 0, orders: 0, expRel: -0.87 }),
    row(null, 8, { exposure: 41, clicks: 0, carts: 0, orders: 0, expRel: -0.98, onSale: false }),
    row(base[6], 9, { exposure: 305, clicks: 8, carts: 1, orders: 0, expRel: -0.38, limited: true }),
    row(null, 10, { exposure: 960, clicks: 9, carts: 2, orders: 0, expRel: 2.1 }),
    ...Array.from({ length: 40 }, (_, n) => row(null, n + 11, { exposure: 20 + n * 7, clicks: n % 5, carts: 0, orders: 0, expRel: 0.1 })),
  ];
  const scaled = (times: number) => rows.map((item: any) => ({ ...item, exposure: Math.round(item.exposure * times), clicks: Math.round(item.clicks * times), carts: Math.round(item.carts * times), orders: Math.round(item.orders * times) }));
  // 一天的数：按比例缩小，出单按商品轮着来。
  const part = (times: number, ago: number) => rows.map((item: any, n) => ({ ...item, exposure: Math.round(item.exposure * times), clicks: Math.round(item.clicks * times), carts: Math.round(item.carts * times), orders: [(ago * 7) % 4 ? 1 : 2, ago % 3 ? 1 : 0, ago % 5 ? 0 : 2, ago % 4 ? 0 : 1][n] || 0 }));
  for (let ago = 25; ago >= 1; ago -= 1) {
    if (ago === 12) continue;
    const times = 0.85 + 0.25 * Math.sin(ago / 3) + (25 - ago) * 0.006;
    await engine.call("/api/saas/plugin/temu-shop/result", {
      mallId, storeName, region: "us",
      week: { day: day(ago), total: 1255, rows: ago === 1 ? rows : scaled(times).map((item: any, n) => ({ ...item, orders: Math.max(0, item.orders + [4, -3, 2, -1, 1][n] || 0) })) },
      yesterday: { day: day(ago), rows: part(0.14 * times, ago) },
      ...(ago === 1 ? { today: { rows: part(0.06, 0) }, month: { day: day(1), total: 1255, rows: scaled(3.9) } } : {}),
    });
  }
}
