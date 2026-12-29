/** U60 估算共用一套字段和边界。示例只用来填页面，模型必须提供全部数字。 */
const count = { integer: true };
const stock = { integer: true, min: 1 };
const percent = { max: 100 };
const positive = { min: 0.000001 };
const delivery = { ...positive, ...percent };
const tuning = { integer: true, max: 5 };
const temperature = { min: -273.15 };
const round = (n) => n.toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(n) < 0.01 ? 6 : 2 });
const invalid = (error) => ({ ok: false, text: error });

/**
 * @param {string} title
 * @param {{label:string,example:number,min?:number,max?:number,integer?:boolean}[]} params
 * @param {(values:number[])=>string|{ok:boolean,text:string}} compute
 */
function model(title, params, compute) {
  const fields = params.map((field) => ({ min: 0, max: 1_000_000, integer: false, ...field }));
  /** @param {number[]} values */
  function evaluate(values) {
    if (!Array.isArray(values) || values.length !== fields.length)
      return invalid('需要按顺序填全 ' + fields.length + ' 项。');
    for (const [i, { label, min, max, integer }] of fields.entries()) {
      const n = values[i];
      if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
        return invalid(
          label + ' 的最小值为 ' + min + '，最大值为 ' + max + (integer ? '，请填写整数。' : '。'),
        );
      }
    }
    const result = compute(values);
    return typeof result === 'string' ? { ok: true, text: result } : result;
  }
  return { title, fields, evaluate };
}

/**
 * 比较三层的六种顺序。两面内墙等长，外侧按接触比例折算。
 * 只排序温差。传热率、门、管线和运行负荷要另测。
 * 输入已经过字段范围检查，顺序与 book_large_base 一致。
 * @param {number[]} values
 */
export function rankThermalLayouts(values) {
  const [a, b, c, bottom, top, lower, upper, fixed] = values;
  const target = [a, b, c];
  const cases = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  const layouts = cases.filter(p => !fixed || p[fixed - 1] === fixed - 1).map(p => {
    const temperatures = p.map(i => target[i]);
    const [x, y, z] = temperatures;
    const gaps = [Math.abs(x - bottom), Math.abs(y - x), Math.abs(z - y), Math.abs(top - z)];
    const inside = gaps[1] + gaps[2];
    const outside = (lower * gaps[0] + upper * gaps[3]) / 100;
    return {
      order: p.map(i => 'ABC'[i]).join(''),
      temperatures,
      moved: p.filter((v, i) => i !== v).length,
      gaps,
      inside,
      outside,
      score: inside + outside,
    };
  });
  const current = layouts[0];
  const minimum = Math.min(...layouts.map(p => p.score));
  const tied = layouts.filter(p => Math.abs(p.score - minimum) < 1e-8);
  const best = tied.reduce((prev, p) => p.moved < prev.moved ? p : prev);
  return { current, best, layouts, ties: tied.length };
}

/** 按章节选用明确的算法。没有对应估算时只读原文。
 * @param {string} id
 */
export function handbookEstimate(id) {
  switch (id) {
    case 'book_hydra_bank':
      return model(
        '多台电解器能连续送出多少氧',
        [
          { label: '电解器台数', example: 5, ...stock },
          { label: '可开机时间 %', example: 100, ...percent },
          { label: '稳定清水 kg/s', example: 5 },
          { label: '可用氧泵数', example: 9, ...count },
          { label: '氧气独立干管数', example: 5, ...count },
          { label: '氧端持续接收 kg/s', example: 4.5 },
          { label: '可用氢泵数', example: 2, ...count },
          { label: '氢气独立干管数', example: 1, ...count },
          { label: '氢端持续接收 kg/s', example: 0.6 },
          { label: '目标供氧 kg/s', example: 4.44 },
          { label: '外框占格', example: 180, ...stock },
        ],
        ([units, duty, water, oPumps, oPipes, oSink, hPumps, hPipes, hSink, demand, area]) => {
          const labels = ['电解工时', '供水', '氧泵', '氧管', '氧端接收', '氢泵', '氢管', '氢端接收'];
          const limits = [units * duty / 100, water, oPumps * 0.5 / 0.888, oPipes / 0.888,
            oSink / 0.888, hPumps * 0.5 / 0.112, hPipes / 0.112, hSink / 0.112];
          const input = Math.min(...limits);
          const oxygen = input * 0.888;
          const reasons = labels.filter((_, i) => Math.abs(limits[i] - input) < 1e-8).join('、');
          const targetH = demand * 112 / 888;
          const up = (n) => Math.max(0, Math.ceil(n - 1e-9));
          return [
            '连续上限为氧 ' + round(oxygen) + ' kg/s、氢 ' + round(input * 0.112) +
              ' kg/s，耗水 ' + round(input) + ' kg/s。限制来自' + reasons + '。',
            '每百格最多送氧 ' + round(100 * oxygen / area) + ' kg/s。' +
              (demand - oxygen > 1e-8 ? '目标仍缺 ' + round(demand - oxygen) + ' kg/s。' : '理论上覆盖目标。'),
            '达到目标至少要氧泵 ' + up(2 * demand) + ' 台、氧管 ' + up(demand) +
              ' 根，氢泵 ' + up(2 * targetH) + ' 台、氢管 ' + up(targetH) + ' 根。',
            '按满包、可均分和两端长期可接收估算。逐支复核接管、分舱和独立电路。暂存只能推迟背压。',
          ].join('\n');
        },
      );
    case 'book_farm_expansion':
      return model(
        '首收前缺粮和扩种步数',
        [
          { label: '全员实际食量 kcal/周期', example: 3000 },
          { label: '可吃且能取到的库存 kcal', example: 7200 },
          { label: '距首次送达的周期数', example: 3.5 },
          { label: '每株每收可吃 kcal', example: 600, ...positive },
          { label: '完整收获间隔（周期）', example: 3, ...positive },
          { label: '含停种和损失的有效率 %', example: 80, ...delivery },
          { label: '现有有效株位', example: 8, ...count },
          { label: '每次扩建新增株位', example: 8, ...stock },
        ],
        ([demand, stock, delay, yieldKcal, interval, efficiency, slots, addition]) => {
          const each = yieldKcal * efficiency / (100 * interval);
          const needed = Math.ceil(demand / each);
          const extra = Math.max(0, Math.ceil((needed - slots) / addition));
          const total = slots + extra * addition;
          const gap = Math.max(0, demand * delay - stock);
          return [
            '首收送达前缺 ' + round(gap) + ' kcal。' + (gap > 0 ? '另找立即可吃的来源。' : '留意途中腐败。'),
            '稳态每株约 ' + round(each) + ' kcal/周期。目标至少 ' + needed + ' 株，扩建 ' +
              extra + ' 次后共 ' + total + ' 个株位，余 ' + (total - needed) + ' 个。',
            '仅比较同一种作物。空位可留作补种，不计入供粮。另核灌溉、光照、可达和首批成熟时间。',
          ].join('\n');
        },
      );
    case 'book_volcano_boiler':
      return model(
        '石油锅关阀后的接收余量',
        [
          { label: '自动截断阀后的可满管格数', example: 72, ...count },
          { label: '每格最大油包 kg', example: 10, max: 10 },
          { label: '关断前供油 kg/s', example: 10, max: 10 },
          { label: '检测至实际关断最慢秒数', example: 2 },
          { label: '锅内待转原油与落滴 kg', example: 330 },
          { label: '槽、堰和设备还会流向冷端的石油 kg', example: 4000 },
          { label: '高位触发后到危险水位之间可用 kg', example: 5500 },
          { label: '另留安全余量 kg', example: 500 },
        ],
        ([cells, packet, flow, lag, raw, product, room, reserve]) => {
          const line = cells * packet;
          const waiting = line + flow * lag + raw;
          const total = waiting + product + reserve;
          return [
            '阀后最多 ' + round(line) + ' kg，含关断延迟及锅内原油共 ' + round(waiting) + ' kg 待转。',
            '按全量转化、下游不排出计，冷端至少再留 ' + round(total) + ' kg。' +
              (room >= total ? '预算余 ' + round(room - total) + ' kg。' : '还缺 ' + round(total - room) + ' kg，提前停料或增容。'),
            '按一条进口计算。支线和桥按实际在途包另加。不能从单格压力推算整池余量，另查堵泵、回灌和余热。',
          ].join('\n');
        },
      );
    case 'book_module_scale':
      return model(
        '比较两种布局每周期的路程和用地',
        [
          { label: '每天实际往返次数', example: 12, ...count },
          { label: '甲单程实测秒数', example: 8 },
          { label: '乙单程实测秒数', example: 3 },
          { label: '甲占格含专用通道', example: 168, ...stock },
          { label: '乙占格含专用通道', example: 180, ...stock },
          { label: '甲每周期净交付量', example: 1200 },
          { label: '乙每周期净交付量（同单位）', example: 1200 },
        ],
        ([trips, a, b, cellsA, cellsB, outA, outB]) => {
          const saved = trips * 2 * (a - b);
          return [
            '甲往返 ' + round(trips * 2 * a) + ' 人秒，乙 ' + round(trips * 2 * b) +
              ' 人秒。乙每周期' + (saved >= 0 ? '节省 ' : '增加 ') + round(Math.abs(saved)) + ' 人秒。',
            '每百格净交付量，甲 ' + round(100 * outA / cellsA) + '，乙 ' + round(100 * outB / cellsB) + '。',
            '两方案按相同往返次数和去回等时比较。回程不同可填去回均值。排队、动物移动、共享梯井和运载变化另计。',
          ].join('\n');
        },
      );
    case 'book_opening_crew':
      return model(
        '错班前先算晚间工时',
        [
          { label: '返程秒数', example: 35 },
          { label: '如厕与洗手秒数', example: 16 },
          { label: '取餐与进食秒数', example: 20 },
          { label: '排队及余量秒数', example: 10 },
        ],
        (v) => {
          const t = v.reduce((a, b) => a + b, 0),
            count = Math.ceil(t / 25);
          return (
            '各段用时合计 ' +
            round(t) +
            ' 秒，至少 ' +
            count +
            ' 格休息。' +
            (count > 24
              ? '已超过一周期，先缩短路线。'
              : '按每格 25 秒算，余 ' + round(25 * count - t) + ' 秒。请另留睡眠。')
          );
        },
      );
    case 'book_first_cycle':
      return model(
        '起步期的泥土与洗手水',
        [
          { label: '合计如厕次数', example: 9, ...count },
          { label: '合计洗手次数', example: 9, ...count },
          { label: '剩余可用厕次', example: 15, ...count },
        ],
        ([n, s, left]) =>
          '约耗泥土 ' +
          round(13 * n) +
          ' kg、洗手水 ' +
          round(5 * s) +
          ' kg。' +
          (n > left
            ? '须至少补充 ' + Math.ceil((n - left) / 15) + ' 轮 15 次容量。'
            : '厕位容量余 ' + (left - n) + ' 次。') +
          '\n另核初装、实际排队和清掏时间。',
      );
    case 'book_starts':
      return model(
        '取食路径与保底天数',
        [
          { label: '可达库存 kcal', example: 9411 },
          { label: '其中高风险 kcal', example: 4800 },
          { label: '全队 kcal/周期', example: 3000, ...positive },
          { label: '距收获周期', example: 3 },
        ],
        ([a, b, c, d]) =>
          b > a
            ? invalid('高风险库存超过了可达总量。')
            : '账面 ' +
              round(a / c) +
              ' 周期，保守 ' +
              round((a - b) / c) +
              ' 周期。收获前还缺 ' +
              round(Math.max(0, c * d - a + b)) +
              ' kcal。\n不要重复计入同一堆食物。',
      );
    case 'book_sealed_base':
      return model(
        '单台碳素脱离器与净水的消耗',
        [
          { label: '脱离器开机率 %', example: 75, ...percent },
          { label: '可用过滤介质 kg', example: 306.47 },
        ],
        ([pct, s]) =>
          !pct
            ? '机器停机，无消耗也无除碳。'
            : '每周期除二氧化碳 ' +
              round(pct * 1.8) +
              ' kg，需介质 ' +
              round(pct * 1.2) +
              ' kg，可撑约 ' +
              round(s / (pct * 1.2)) +
              ' 周期。\n平均功率约 ' +
              round(1.44 * pct) +
              ' W，两机同时运行需 240 W。按全部回用估算，启动泵另计。',
      );
    case 'book_plumbing':
      return model(
        '卫生回路的溢流与净水负荷',
        [
          { label: '抽水马桶次数', example: 6, ...count },
          { label: '洗手池次数', example: 6, ...count },
        ],
        ([t, s]) => {
          const clean = (t + s) * 5,
            dirty = clean + 6.7 * t;
          return (
            '需水 ' +
            round(clean) +
            ' kg，排污 ' +
            round(dirty) +
            ' kg，净增 ' +
            round(t * 6.7) +
            ' kg。\n只回用进水量约需介质 ' +
            round(clean / 5) +
            ' kg，处理全部污水约需 ' +
            round(dirty / 5) +
            ' kg。'
          );
        },
      );
    case 'book_power':
      return model(
        '最坏并发时的电线余量',
        [
          { label: '线径上限 W', example: 1000 },
          { label: '原有同时负载 W', example: 840 },
          { label: '新增负载 W', example: 240 },
        ],
        ([s, a, b]) =>
          '峰值 ' +
          round(a + b) +
          ' W，' +
          (s >= a + b ? '剩余 ' + round(s - a - b) + ' W。' : '超过线径 ' + round(a + b - s) + ' W。') +
          '\n另查实际同网、变压器、发电和电池。',
      );
    case 'book_spom':
    case 'book_hydra':
      return model(
        '按生活用氧估算电解器数量',
        [
          { label: '人数', example: 8, ...count },
          { label: '人均 g/s', example: 100 },
          { label: '实际交付率 %', example: 85, ...delivery },
        ],
        ([people, oxygen, percent]) => {
          const demand = people * oxygen;
          const machines = Math.ceil((demand * 100) / (888 * percent));
          const water = (demand * 600) / 888;
          return [
            `生活用氧 ${round(demand / 1000)} kg/s，约 ${round(demand * 0.6)} kg/周期。`,
            `至少 ${machines} 台电解器，满开时共需 ${machines} kg/s 水。`,
            `按目标供氧，若只因停机减产，每周期耗水约 ${round(water)} kg。`,
            `若折损全在产后，每周期约需 ${round((water * 100) / percent)} kg 水。`,
            '另外核对停机时的备用氧、供电、管道、气压服和其他用氧。',
          ].join('\n');
        },
      );
    case 'book_refinery_charge':
      return model(
        '单炉同种冷却剂的最高入口温度',
        [
          { label: '本炉对冷却剂放热 kDTU', example: 93564.52 },
          { label: '本炉实际参与质量 kg', example: 400, ...positive },
          { label: '液体比热 DTU/(g·K)', example: 4.179, ...positive },
          { label: '最热冷却剂的入炉温度 °C', example: 74.14, ...temperature },
          { label: '液体高温转变点 °C', example: 99.35, ...temperature },
          { label: '额外温升与预留 °C', example: 5 },
        ],
        ([energy, mass, shc, start, limit, pad]) => {
          const delta = energy / (mass * shc);
          const end = start + delta, max = limit - pad - delta, gap = max - start;
          return [
            '估算本炉升温 ' + round(delta) + '°C，最热冷却剂将到 ' + round(end) + '°C。',
            max <= -273.15 ? '无法满足给定余量。' :
              '扣除预留后，入炉应低于约 ' + round(max) + '°C。剩余温差 ' + round(gap) + '°C。',
            gap <= 0 ? '相变余量不足，先换冷源或另排低热量产品。' :
              '估算有余量，仍须核对加工仓、旧液、全程最高温和排出口。',
            '只对同种冷却剂的单炉质量计算。进料仓和待排仓不参与这一炉。',
          ].join('\n');
        },
      );
    case 'book_steel':
    case 'book_advanced_materials':
      return model(
        '按钢材目标换算整批辅料',
        [
          { label: '目标钢 kg', example: 1200 },
          { label: '现有石灰 kg', example: 0 },
          { label: '现有精炼碳 kg', example: 0 },
        ],
        ([n, l, c]) => {
          const batches = Math.ceil(n / 100),
            lime = Math.max(0, 10 * batches - l),
            coal = Math.ceil(Math.max(0, 20 * batches - c) / 100);
          return (
            batches +
            ' 炉，铁 ' +
            round(batches * 70) +
            ' kg。石灰还差 ' +
            round(lime) +
            ' kg。\n化石 ' +
            Math.ceil(lime / 5) +
            ' 批或珊瑚质 ' +
            Math.ceil(lime / 10) +
            ' 批，每批 100 kg。另烧煤 ' +
            round(coal * 125) +
            ' kg，窑炉 ' +
            coal +
            ' 批。'
          );
        },
      );
    case 'book_oil_well':
      return model(
        '各井平均开机率相同时的产出',
        [
          { label: '井数', example: 3, ...count },
          { label: '实际开机率 %', example: 80, ...percent },
        ],
        ([n, p]) =>
          '每周期耗水 ' +
          round(n * 6 * p) +
          ' kg，产原油约 ' +
          round(n * p * 20) +
          ' kg。\n平均 ' +
          round((n * p) / 30) +
          ' kg/s。单井按 10/3 kg/s 估算，另核泄压工时、收油与原油管峰值。',
      );
    case 'book_refinery':
      return model(
        '人工精炼的批量物料账',
        [
          { label: '可供原油 kg', example: 360 },
          { label: '未加工余量 kg', example: 10 },
        ],
        ([a, b]) =>
          b > a
            ? invalid('未加工余量超过了可供原油。')
            : '加工原油 ' +
              round(a - b) +
              ' kg，产石油 ' +
              round((a - b) / 2) +
              ' kg，天然气约 ' +
              round((a - b) * 0.009) +
              ' kg。\n按额定速率需操作 ' +
              round((a - b) / 10) +
              ' 秒。分开盘点室内、管中和库内。',
      );
    case 'book_boiler':
      return model(
        '换热器之后的补热需求',
        [
          { label: '流量 kg/s', example: 10 },
          { label: '入池前 °C', example: 380, ...temperature },
          { label: '目标 °C', example: 405, ...temperature },
        ],
        ([f, t, h]) =>
          h < t
            ? invalid('目标温度低于来油温度。')
            : '按原油比热 1.69 计算，补热约 ' +
              round(f * 1.69 * (h - t)) +
              ' kDTU/s。\n只算显热，还要检查相变、漏热、停流和启动热容。',
      );
    case 'book_crops':
      return model(
        '从热量缺口反推种植规模',
        [
          { label: '缺口 kcal/周期', example: 3000 },
          { label: '单株每茬 kcal', example: 600, ...positive },
          { label: '实际每茬周期', example: 3, ...positive },
          { label: '冗余 %', example: 20 },
          { label: '每株日耗肥 kg', example: 10 },
        ],
        ([k, y, t, m, g]) => {
          const n = Math.ceil(((k * t) / y) * (1 + m / 100));
          return (
            '约 ' + n + ' 株，每周期约需肥料 ' + round(n * g) + ' kg。\n默认用驯化米虱木估算，首收前另备口粮。'
          );
        },
      );
    case 'book_ranches':
      return model(
        '哈奇的空间与饲料上限',
        [
          { label: '有效格数', example: 96, ...count },
          { label: '可用饲料 kg', example: 5600 },
          { label: '保留周期', example: 5, ...positive },
        ],
        ([a, k, t]) =>
          '按每只 12 格、每周期 140 kg 估算，空间可养 ' +
          Math.floor(a / 12) +
          ' 只，饲料可养 ' +
          Math.floor(k / (140 * t)) +
          ' 只。\n取较小值，再检查畜舍判定、蛋和幼体。',
      );
    case 'book_egg_nursery':
      return model(
        '同一枚蛋，下次巡查前会孵化还是先失活',
        [
          { label: '上次孵化进度 %', example: 65, ...percent },
          { label: '本次孵化进度 %', example: 65, ...percent },
          { label: '上次活力 %', example: 16, ...percent },
          { label: '本次活力 %', example: 13, ...percent },
          { label: '两次相隔模拟秒', example: 180, ...positive },
          { label: '下一次巡查或取出还需秒', example: 900 },
        ],
        ([a, b, v, w, dt, next]) => {
          if (b < a) return invalid('孵化条回退，先核对同一会话中的蛋、动作与进度上限。');
          if (w === 0) return '活力已到下限。先查失活状态、当前实物与接种来源。不能计为后备。';
          if (b === 100) return '进度已满，查孵化动作和出现的幼体。不要把蛋和幼体同时计入。';
          const gain = b - a, loss = v - w;
          const birth = gain > 0 ? dt * (100 - b) / gain : Infinity;
          const limit = loss > 0 ? dt * w / loss : Infinity;
          const growth = gain > 0 ? '按这段速度，进度到满约需 ' + round(birth) + ' 秒。' :
            '这段进度没有增加。查存放位置、抑制和实际时间。';
          const risk = loss > 0 ? '活力到下限约剩 ' + round(limit) + ' 秒。' :
            '本段未见活力下降，不能外推出失活期限。';
          const first = Math.min(birth, limit);
          const todo = first === Infinity ? '换一个完整的稳定窗口再量。' :
            limit <= birth && next >= limit ? '下次巡查已经太迟或刚好碰线。先保种，排除堵轨和仓储。' :
            birth < limit && next >= birth ? '巡查之前或当时可能已到孵化点。先备接收位，再查实物。' :
            '预计巡查后到较早的边界还有约 ' + round(first - next) + ' 秒。';
          return [growth, risk, todo, '只用于同一枚蛋、同一状态和效果的连续片段。改变存放处或摇篮曲到期后重新计时。'].join('\n');
        },
      );
    case 'book_pond_rooms':
      return model(
        '共享水域里，放生点还能补几条',
        [
          { label: '同房符合筛选且未装袋未被困，条', example: 7, ...count },
          { label: '同池其他位置符合条件，条', example: 1, ...count },
          { label: '设备当前计数，条', example: 8, ...count },
          { label: '放生点目标只数', example: 8, ...count },
          { label: '另有已确认未入账的在途鱼，条', example: 0, ...count },
          { label: '全池与原生个体均已核齐填 1，否则 0', example: 1, ...count, max: 1 },
        ],
        ([home, other, seen, target, pending, complete]) => {
          const total = home + other;
          const first = '本房 ' + round(home) + ' 条，另有 ' + round(other) + ' 条，合计 ' + round(total) + ' 条。';
          if (!complete) return first + '这里只是可见位置小计。未核齐整池与缓存，先不安排新鱼。';
          if (seen !== total) return first + '与设备相差 ' + round(Math.abs(seen - total)) +
            ' 条，先复核筛选、被困和装袋状态，待正常刷新后再算。';
          const places = Math.max(0, target - total);
          const allowed = Math.max(0, places - pending);
          const reserve = Math.max(0, target - home - pending);
          return first + '当前空位 ' + round(places) + '，扣除在途后至多补 ' + round(allowed) + ' 条。' +
            (pending > places ? '已有在途超过空位，先查去向。' : '') +
            '\n假设分池后个体位置不变，且在途仍归本房，按只数至多补 ' + round(reserve) +
            ' 条。分池会改变可用水格，重新核容量、温度与食物再下单。';
        },
      );
    case 'book_pacu_lift':
      return model(
        '本批还可送几条，装袋时间还差多少',
        [
          { label: '下池可移取的匹配成鱼，未被预订', example: 4, ...count },
          { label: '下池至少保留的匹配成鱼', example: 2, ...count },
          { label: '上池希望保有的数量', example: 4, ...count },
          { label: '已经在上池解袋留下的鱼', example: 2, ...count },
          { label: '已派、已装袋或正被搬往上池的其他鱼', example: 1, ...count },
          { label: '跟踪对象的脱袋时限，游戏秒', example: 300, ...positive },
          { label: '当前原生装袋动作累计秒数', example: 210 },
        ],
        ([pool, reserve, target, live, pending, timeout, elapsed]) => {
          const spare = Math.max(0, pool - reserve);
          const gap = Math.max(0, target - live - pending);
          const cap = Math.min(spare, gap);
          const left = Math.max(0, timeout - elapsed);
          return '下池可再移取 ' + spare + ' 条。上池扣除在途后还空 ' + gap +
            ' 个位置。本批至多 ' + cap + ' 条。' +
            (live + pending > target ? '按在途全到预计超出 ' + (live + pending - target) + ' 条。' : '') +
            (cap === 0 ? '保持红灯，先核已有派工。' : '先试一条，确认上层接住再继续。') +
            '\n假定未进入储存或改派。' +
            (left > 0 ? '最早再等 ' + round(left) + ' 秒才达到脱袋时限。' : '时限已经达到，继续核实际脱袋动作与落点。') +
            '时间不等于转运成功。未核清在途个体、池区和筛选时不要放行。';
        },
      );
    case 'book_pacu_audit':
      return model(
        '刚补进的成鱼来得及产下一枚蛋吗',
        [
          { label: '当前年龄（周期）', example: 11.4 },
          { label: '按本只动物估计的寿命（周期）', example: 25, ...positive },
          { label: '当前繁殖进度 %', example: 0, ...percent },
          { label: '实测每周期增加的百分点', example: 6.67 },
        ],
        ([age, life, progress, rate]) => {
          if (age > life) return invalid('当前年龄已超过填入的寿命，请核对同一只成鱼。');
          const left = life - age;
          if (progress === 100) return '繁殖条已满。另查产蛋行为、拥挤、出口、扫臂和实物，不能把满条当成已出蛋。';
          if (left === 0) return '已到估计寿命，没有剩余的繁殖时间预算。';
          const needed = 100 - progress, wait = needed / rate;
          const lead = '估计还剩 ' + round(left) + ' 周期，至少需每周期增加 ' + round(needed / left) + ' 个百分点。';
          if (rate === 0) return lead + '按当前停滞状态无法补满。查幸福、饲料、成熟、池区及产蛋条件。';
          const slack = left - wait;
          return lead + '\n按所填速度约需 ' + round(wait) + ' 周期，' +
            (slack < -1e-7 ? '约差 ' + round(-slack) + ' 周期。' : slack > 1e-7 ?
              '余量约 ' + round(slack) + ' 周期。' : '没有时间余量。') +
            '只适用于已成熟个体。用同一编号且未重置的一段实测进度，另留停繁、产蛋和转运时间。';
        },
      );
    case 'book_tower_kelp':
      return model(
        '塔藻收获与矿甲龟饲料',
        [
          { label: '家养根株数', example: 2, ...count },
          { label: '这些植株已长成的有效藻段总数', example: 16, ...count },
          { label: '同一段两次实际出产间隔（周期）', example: 7, ...positive },
          { label: '出产后可供取食的比例 %', example: 90, ...percent },
          { label: '按满食量计的成年矿甲龟只数', example: 2, ...stock },
          { label: '距下一批可取食还要几周期', example: 1.5 },
          { label: '现在能吃到的藻蝌蚪只数', example: 2, ...count },
          { label: '另外可用的海苔 kg', example: 10 },
        ],
        ([plants, stems, interval, pct, adults, wait, live, nori]) => {
          if (stems > plants * 8) return invalid('有效藻段数超过每株八段。不要把基部或同一段的多批收获重复计入。');
          const supply = stems * pct / (100 * interval);
          const need = adults * 2;
          const balance = supply - need;
          const runway = (live + nori / 10) / need;
          const shortage = Math.max(0, need * wait - live - nori / 10);
          return [
            '按家养满供，每周期备污染水 ' + round(plants * 30) + ' kg、污染土 ' + round(plants * 40) + ' kg。',
            '平均可用 ' + round(supply) + ' 只/周期，需要 ' + need + ' 只/周期。' +
              (balance < 0 ? '平均每周期缺 ' + round(-balance) + ' 只，可另补海苔约 ' + round(-balance * 10) + ' kg。'
                : '平均每周期余 ' + round(balance) + ' 只。'),
            '当前约够 ' + round(runway) + ' 周期。' +
              (shortage > 0 ? '等到下一批还缺约 ' + round(shortage * 10) + ' kg 海苔或 ' + Math.ceil(shortage) + ' 只活饵。'
                : '按均匀消耗可等到下一批。') +
              '同一只活饵及其掉落只算一次。另查进食间隔、空间和工时。',
            '若每只都满进度剪一次，共掉落 ' + round(adults * 250) + ' kg 铁矿。按连续满供、每 10 周期一剪，折合 ' +
              round(adults * 250 / 10) + ' kg/周期。按批掉落，等待修剪和运输期间不能当作已入库。',
          ].join('\n');
        },
      );
    case 'book_natural_backwall':
      return model(
        '同一格的前景与天然背景墙能交换多少热',
        [
          { label: '同条件重合格数', example: 24, ...stock },
          { label: '每格前景质量 kg', example: 745, ...positive },
          { label: '前景比热 kDTU/(kg·K)', example: 8.44, ...positive },
          { label: '前景初温 °C', example: -31, ...temperature },
          { label: '每格背景质量 kg，确认无墙填 0', example: 1000 },
          { label: '背景比热 kDTU/(kg·K)', example: 0.8, ...positive },
          { label: '背景初温 °C', example: 20, ...temperature },
          { label: '计划一起调至 °C', example: -31, ...temperature },
        ],
        ([cells, mass, cp, temp, rear, shc, start, target]) => {
          const front = mass * cp;
          const back = rear * shc;
          const delta = back / (front + back) * (start - temp);
          const burden = (start - target) * back * cells;
          const moved = front * cells * delta;
          return '两层单独均温约 ' + round(temp + delta) + '°C。前景合计' +
            (moved === 0 ? '不变' : (moved > 0 ? '得热 ' : '失热 ') + round(Math.abs(moved)) + ' kDTU') +
            '。若都调到目标，单计背景还需' +
            (burden === 0 ? '处理 0 kDTU' : (burden > 0 ? '移走 ' : '补入 ') + round(Math.abs(burden)) + ' kDTU') +
            '。两种算法勿相加。忽略相变和其他传热，不能作耗时、稳态负荷或功率。';
        },
      );
    case 'book_ice_contact':
      return model(
        '一格气体能否支付 5 kg 冰的局部相变耗热',
        [
          { label: '天然清水冰质量 kg', example: 815, ...positive },
          { label: '冰温 °C', example: -6.8, ...temperature },
          { label: '紧贴冰的单格气体质量 kg', example: 12.4, ...positive },
          { label: '气温 °C', example: 2.5, ...temperature },
          { label: '气体比热 kDTU/(kg·K)', example: 0.846, ...positive },
          { label: '气体标称低温相变点 °C', example: -48.15, ...temperature },
        ],
        ([ice, cold, mass, hot, capacity, low]) => {
          if (ice <= 5 || cold >= -3.65 || hot <= 2.35)
            return '未通过天然冰局部相变的质量或温差筛查。边界值和普通导热另查。';
          const energy = 5 * 4.179 * (2.35 - cold);
          const drop = energy / (mass * capacity);
          const remaining = hot - drop - low - 6;
          return '约需 ' + round(energy) + ' kDTU，单格气体需降 ' + round(drop) + '°C。' +
            (remaining > 0 ? '距气体低温相变点加 6°C 还余 ' + round(remaining) + '°C。' : '单格气体余热不足。') +
            '核对真实接触、普通传热和落水位置，不推断必然触发或融冰速度。';
        },
      );
    case 'book_droplet_balance':
      return model(
        '落液量和下方储量能否对上',
        [
          { label: '本段请求成为落滴的质量 kg', example: 100 },
          { label: '本段提交回模拟的质量 kg', example: 90 },
          { label: '在途净增 kg，末减初，可为负', example: 10, min: -1_000_000 },
          { label: '接收区净增 kg，末减初，可为负', example: 84, min: -1_000_000 },
          { label: '本段游戏秒', example: 60, ...positive },
          { label: '本段交回液体的质量加权均温 °C', example: 50, ...temperature },
          { label: '参考温度 °C', example: 30, ...temperature },
          { label: '同种液体比热 kDTU/(kg·K)', example: 4.179, ...positive },
        ],
        ([sent, back, pending, change, seconds, temp, ref, capacity]) => {
          const balance = sent - back - pending;
          return '落滴差额 ' + round(balance) + ' kg。提交速率 ' + round(back / seconds) +
            ' kg/s，接收区净增 ' + round(change) + ' kg，净增减提交 ' + round(change - back) +
            ' kg。提交量相对参考温度携带 ' + round(back * (temp - ref) * capacity) +
            ' kDTU。检查跨界、各落点、相变和其他进出。';
        },
      );
    case 'book_coral_balance':
      return model(
        '对齐同一观察时段的池顶氧、气泡与外送',
        [
          { label: '观察秒数', example: 600, ...positive },
          { label: '珊瑚新发气泡合计 kg', example: 165 },
          { label: '外部入池氧 kg', example: 0 },
          { label: '期初网格氧加在途氧 kg', example: 11 },
          { label: '期末网格氧加在途氧 kg', example: 15 },
          { label: '外送跨出边界的氧 kg', example: 68 },
          { label: '已确认的其他净耗氧 kg', example: 3 },
          { label: '鱼吸氧请求合计 kg', example: 90 },
        ],
        ([dt, made, imported, start, end, sent, known, requested]) => {
          const delta = end - start;
          const missing = made + imported - sent - known - delta;
          const why = missing < -1e-7
            ? '有额外来源或统计偏差。复查边界、补氧与时间。'
            : missing > requested + 1e-7
              ? '即使全额响应，仍差 ' + round(missing - requested) + ' kg。查边界、模拟延迟、逸散与其他用氧。'
              : '与请求范围相容。不能凭此确认鱼实收或没有漏气。';
          return '气泡 ' + round(1000 * made / dt) + ' g/s，实际外送 ' + round(1000 * sent / dt) +
            ' g/s。全池氧' + (delta === 0 ? '不变' : (delta < 0 ? '减少 ' : '增加 ') + round(Math.abs(delta)) + ' kg') + '。' +
            (delta < 0 ? '外送可能在消耗库存。' : '') +
            '\n扣除外送、已知消耗与库存变化，尚待解释 ' + round(missing) + ' kg。' + why +
            '\n只算同一气室和时段。鱼的请求上限为 ' + round(requested) +
            ' kg，未量到的收支不能填零，不能据短窗承诺供氧。';
        },
      );
    case 'book_aquaculture':
      return model(
        '帕库鱼的连通水域与藻类',
        [
          { label: '同池有效液格', example: 24, ...count },
          { label: '拟养数量', example: 2, ...stock },
          { label: '分给鱼的藻类 kg', example: 150 },
        ],
        ([a, n, k]) =>
          '按每只 8 格，空间参考上限 ' +
          Math.floor(a / 8) +
          ' 只。' +
          (n * 8 > a ? '拟养数量超过此值。' : '') +
          '\n按每只每周期 7.5 kg 藻类估算，饲料约够 ' +
          round(k / (n * 7.5)) +
          ' 周期。',
      );
    case 'book_beeta_hive':
      return model(
        '按供矿和检修时长分别核算',
        [
          { label: '在用巢数', example: 2, ...stock },
          { label: '观察周期数', example: 2, ...positive },
          { label: '预计每巢耗矿 kg/周期', example: 8 },
          { label: '可交付的铀矿 kg', example: 25 },
          { label: '同时睡眠的成蜂和幼蜂总数', example: 8, ...count },
          { label: '从睡眠至撤出秒数', example: 60 },
          { label: '另备的二氧化碳 kg', example: 40 },
        ],
        ([hives, cycles, rate, ore, asleep, seconds, supply]) => {
          const goal = hives * cycles * rate;
          const processed = Math.min(goal, ore);
          const gas = asleep * seconds * 0.1;
          return [
            '计划耗矿 ' + round(goal) + ' kg，按可交付量最多处理 ' + round(processed) + ' kg。' +
              (ore < goal ? '还缺 ' + round(goal - ore) + ' kg 原矿。' : ''),
            '这批矿完全处理后，名义产出浓缩铀 ' + round(processed * 0.9) + ' kg。另查巢内积存和可收取量。',
            '睡眠耗气约 ' + round(gas) + ' kg。' + (gas > supply ? '仅此项还缺 ' + round(gas - supply) + ' kg。' : '') +
              '另计初填、唤醒差异、混气和开门损失。逐只确认睡眠，不能据此放行。',
          ].join('\n');
        },
      );
    case 'book_dlc_ecology':
      return model(
        '气囊芦荟的冰与氧石',
        [
          { label: '驯化株数', example: 4, ...stock },
          { label: '可用冰 kg', example: 400 },
        ],
        ([n, k]) =>
          '每周期耗冰约 ' +
          round(n * 20) +
          ' kg，能撑 ' +
          round(k / (n * 20)) +
          ' 周期。平均每周期收 ' +
          round(n * 18) +
          ' kg 氧石。\n假定生长正常、每两周期收一次。另算首收、搬运和放氧条件。',
      );
    case 'book_remote_work':
      return model(
        '远程作业一轮能省多少工时',
        [
          { label: '省掉完整往返次数', example: 4, ...count },
          { label: '每趟远行秒数，只计路途', example: 54 },
          { label: '改为上机的总额外人秒，含短途、等待、操作时差', example: 48 },
          { label: '各控制器实际耗盘秒数之和', example: 144 },
          { label: '各作业机实际受控秒数之和', example: 120 },
        ],
        ([trips, travel, extra, controller, worker]) => {
          const saving = trips * travel - extra;
          const text = saving > 0 ? '节约约 ' + round(saving) + ' 人秒' :
            saving < 0 ? '多用约 ' + round(-saving) + ' 人秒' : '净节省为零';
          return text + '。数据磁盘约 ' + round(controller / 75) + ' 个，消耗润滑油约 ' + round(worker / 30) +
            ' kg，产生粘渣油约 ' + round(worker / 30) + ' kg。在席时长不等于实际耗盘时长。另核送货、回坞、表计和现场检修。';
        },
      );
    case 'book_bionics':
      return model(
        '混编队伍的移动电源预算',
        [
          { label: '仿生人数量', example: 2, ...count },
          { label: '补给间隔（周期）', example: 3 },
          { label: '人均耗电 W', example: 200 },
          { label: '现有满包', example: 4, ...count },
        ],
        ([n, t, w, p]) => {
          const q = Math.ceil((n * t * w) / 200);
          return (
            '按每包 120 kJ，至少 ' +
            q +
            ' 个满包的电量，另备 ' +
            Math.max(q - p, 0) +
            ' 个。\n未含空载、等待和个体余量。金属一次性移动电源每只约需 200 kg 矿石。'
          );
        },
      );
    case 'book_rail_heat':
      return model(
        '这批货的热量在路上多了多少，到站后还要带走多少',
        [
          { label: '同种实收重量 kg', example: 10, ...positive },
          { label: '比热 kDTU/(kg·K)', example: 3.47, ...positive, max: 100 },
          { label: '发车质量加权均温 °C', example: 28.67, ...temperature },
          { label: '到货质量加权均温 °C', example: 32.52, ...temperature },
          { label: '目标温度 °C', example: -18, ...temperature },
          { label: '统计这批交付的窗口秒数', example: 600, ...positive },
        ],
        ([mass, cp, start, end, target, seconds]) => {
          const capacity = mass * cp;
          const along = capacity * (end - start);
          const cool = capacity * Math.max(0, end - target);
          const origin = capacity * Math.max(0, start - target);
          const saved = Math.max(0, cool - origin);
          return [
            (along < 0 ? '货物沿途放热 ' : '货物沿途吸热 ') + round(Math.abs(along)) + ' kDTU。',
            '到站后需移热 ' + round(cool) + ' kDTU，折合窗口平均 ' + round(cool / seconds) + ' kDTU/s。',
            '若到站仍保持发车温度，则需移热 ' + round(origin) + ' kDTU。' +
              (saved > 0 ? '消去沿途净升温可少移 ' + round(saved) + ' kDTU。' : '此次没有额外冷却负担。'),
            '仅算货物显热。沿途净值可能掩盖先升后降。按同一批货、总质量不变、无相变和不混堆计算。若一部分在目标以上、另一部分在目标以下，应分堆算再加总。',
          ].join('\n');
        },
      );
    case 'book_batch_chill':
      return model(
        '新货与旧货合并会到几度，分开时还要移走多少热',
        [
          { label: '旧货 kg', example: 20, ...positive },
          { label: '旧货 °C', example: 4.03, ...temperature },
          { label: '实收新货 kg', example: 10, ...positive },
          { label: '实收新货 °C', example: 33.14, ...temperature },
          { label: '同种货物比热 kDTU/(kg·K)', example: 3.47, ...positive, max: 100 },
          { label: '目标 °C', example: -18, ...temperature },
          { label: '批次间隔秒', example: 600, ...positive },
          { label: '近目标时这批货实测净放热 kDTU/s', example: 3, min: 0 },
        ],
        ([oldKg, oldT, freshKg, freshT, cp, target, gap, rate]) => {
          const mixed = (oldKg * oldT + freshKg * freshT) / (oldKg + freshKg);
          const change = freshKg * (freshT - oldT) / (oldKg + freshKg);
          const initial = oldKg * cp * Math.max(0, oldT - target);
          const incoming = freshKg * cp * Math.max(0, freshT - target);
          const separate = initial + incoming;
          const combined = (oldKg + freshKg) * cp * Math.max(0, mixed - target);
          return [
            '若两堆完全合并，理想混温 ' + round(mixed) + '°C，之后待移 ' + round(combined) + ' kDTU。',
            change === 0 ? '两批同温，合堆不改变旧货温度。' :
              '只算两堆之间的热交换，旧货' + (change > 0 ? '升温' : '降温') + '约 ' + round(Math.abs(change)) +
              '°C，' + (change > 0 ? '从新货吸热' : '向新货放热') + '约 ' + round(oldKg * cp * Math.abs(change)) + ' kDTU。此项已含在混温里。',
            '分开处理时，旧货待移 ' + round(initial) + ' kDTU，新货待移 ' + round(incoming) + ' kDTU，共 ' + round(separate) + ' kDTU。',
            '按此频率继续接收同量新货，单是新增负担就有 ' + round(incoming / gap) + ' kDTU/s。',
            separate === 0 ? '两堆都已到目标或更冷。' : rate === 0 ? '没有可用的实测降温速率，暂不能估时。' :
              '按分开处理的合计实测速率不变，还需约 ' + round(separate / rate) + ' 秒。' +
              (separate > rate * gap ? '到下一批时仍有未冷完的货。' : '账面能赶上，另留波动余量。'),
            '仅适用于同种货物，无相变或其他出入。合堆是待验证假设。温度不代替新鲜度和保存条件。',
          ].join('\n');
        },
      );
    case 'book_frozen_pantry':
      return model(
        '清扫器停送后，手边要留几餐',
        [
          { label: '一批最多取餐人数', example: 4, ...stock },
          { label: '每人上界 kcal', example: 1100, ...positive },
          { label: '两批最短间隔 整秒', example: 140, ...stock },
          { label: '从停送到补回 整秒', example: 170, ...count },
          { label: '出餐端可自由取用 kcal', example: 5600, max: 1_000_000_000 },
          { label: '另一路可用备用粮 kcal', example: 2000, max: 1_000_000_000 },
        ],
        ([people, meal, gap, delay, counter, backup]) => {
          // 可能停在第一批到达前一刻。恢复和有人取餐同秒时先扣取餐。
          const batches = 1 + Math.floor(delay / gap);
          const perBatch = people * meal;
          const need = batches * perBatch;
          const missing = Math.max(0, need - counter);
          const balance = counter + backup - need;
          return [
            '预留 ' + round(batches) + ' 批，每批 ' + round(perBatch) + ' kcal，共 ' + round(need) + ' kcal。',
            '出餐端以外至少另备 ' + round(missing) + ' kcal。',
            balance < -0.000001 ? '连同已有备用粮还差 ' + round(-balance) + ' kcal。' :
              Math.abs(balance) <= 0.000001 ? '刚好覆盖，没有波动余量。' : '连同备用粮约余 ' + round(balance) + ' kcal。',
            '同秒先取餐再补货。按共同可吃的菜分别核算，不计仍需这台机器才能拿的库存。',
          ].join('\n');
        },
      );
    case 'book_suit_hall':
      return model(
        '停供后，储气能不能送到换装厅',
        [
          { label: '高峰同时无服的普通复制人数', example: 5, ...stock },
          { label: '每人保守耗氧 g/s', example: 100, ...positive },
          { label: '开门外流等额外耗氧 g/s', example: 100 },
          { label: '希望覆盖的秒数', example: 180, ...positive },
          { label: '开始时储气可交付余量 kg', example: 90 },
          { label: '故障时仍可进储气库的氧 g/s', example: 0 },
          { label: '储气到呼吸区实测上限 g/s', example: 1000 },
        ],
        ([people, rate, leak, seconds, buffer, feed, limit]) => {
          const need = people * rate + leak;
          const draw = Math.max(0, need - feed);
          const must = seconds * draw / 1000;
          const msg = '室内需 ' + round(need) + ' g/s，覆盖本段合计要送 ' + round(need * seconds / 1000) + ' kg。';
          if (limit < need) return msg + '\n出口每秒至少差 ' + round(need - limit) +
            ' g，先恢复出气和退路。储气再多也不能保证这一段持续足量。';
          return msg + (draw > 0 ? '\n需从库存净取 ' + round(must) + ' kg。现有余量约支撑 ' +
            round(buffer * 1000 / draw) + ' 秒。' + (must > buffer + 1e-7 ?
              '少 ' + round(must - buffer) + ' kg。' : '总量可覆盖本段。') :
            '\n若入口持续达到该流量，本段不需净取库存。另试完全断供。') +
            '\n按连续可交付的纯氧估算，未计厅内气层、个人存氧或柜内气体。仍需检查头高处气氛与出口堵塞。';
        },
      );
    case 'book_suit_reserve':
      return model(
        '按同一件装备的耗氧量留足回程',
        [
          { label: '前读数 kg', example: 45, ...positive },
          { label: '当前余氧 kg', example: 42 },
          { label: '两次相隔 秒', example: 40, ...positive },
          { label: '最慢回程 秒', example: 170 },
          { label: '换装与排队 秒', example: 35 },
          { label: '故障余量 秒', example: 75 },
        ],
        ([before, now, time, back, wait, margin]) => {
          if (now >= before) return invalid('未见净消耗。先确认装备编号、是否补气与采样跨度。');
          const rate = (before - now) / time;
          const seconds = now / rate;
          const travel = back + wait + margin;
          const budget = seconds - travel;
          return [
            '实测耗氧 ' + round(rate * 1000) + ' g/s，理论余时 ' + round(seconds) + ' 秒。',
            '回程、等待与预留共 ' + round(travel) + ' 秒，需氧 ' + round(travel * rate) + ' kg。',
            now === 0 ? '罐已空，先核实应急供氧。' :
              budget < -0.000001 ? '按此预算还差 ' + round(-budget) + ' 秒，马上核实最近安全点。' :
              budget < 0.000001 ? '没有剩余作业时间，准备返程。' :
              '可分配给继续作业约 ' + round(budget) + ' 秒。路程改变后重算。',
            '只适用于同一氧气罐的连续消耗。另查退路和防护。',
          ].join('\n');
        },
      );
    case 'book_shaft_safety':
      return model(
        '收工后能否在下一个班段前办完事',
        [
          { label: '可连续休息格数', example: 1, ...count, max: 24 },
          { label: '收尾与换装 秒', example: 8 },
          { label: '最慢单程实测 秒', example: 27 },
          { label: '排队、如厕和用餐 秒', example: 23 },
          { label: '波动备用 秒', example: 5 },
        ],
        ([blocks, finish, journey, needs, spare]) => {
          const seconds = finish + journey + needs + spare;
          const used = Math.ceil(seconds / 25 - Number.EPSILON * seconds / 25);
          const remaining = blocks * 25 - seconds;
          return [
            '预算 ' + round(seconds) + ' 秒，至少 ' + round(used) + ' 格。当前连续窗口 ' + blocks * 25 + ' 秒。',
            used > 24 ? '整周期也不够。另设近端生活点或缩短路线。' :
              blocks < used ? '还差 ' + round(-remaining) + ' 秒，按整格还差 ' + (used - blocks) + ' 格。' :
                '理论余量 ' + round(Math.max(0, remaining)) + ' 秒。再核实睡眠和通行。',
            '各段用游戏秒且不重复计时。路不通先恢复通行，不能拿导航代价作秒数。',
          ].join('\n');
        },
      );
    case 'book_surface_power':
      return model(
        '核算封门时间和备用电力',
        [
          { label: '同时动作的门数', example: 2, ...stock },
          { label: '最短有效预警秒数', example: 65 },
          { label: '最长信号和切换延迟秒数', example: 2 },
          { label: '最慢实测封闭秒数', example: 42, ...positive },
          { label: '额外预留秒数', example: 8 },
          { label: '同期其他关键负载 W', example: 240 },
          { label: '可用备用电量 kJ', example: 20 },
        ],
        ([doors, lead, lag, stroke, reserve, other, stored]) => {
          const gap = lead - lag - stroke - reserve;
          const combined = doors * 120 + other;
          const needed = (doors * 120 * stroke + other * (stroke + lag + reserve)) / 1000;
          return [
            '扣除延迟、动作和预留后还剩 ' + round(gap) + ' 秒。' +
              (gap <= 0 ? '提前量不足，先保持关闭。' : '仍需试验开门中途换向和断电。'),
            '门同时动作需要 ' + round(doors * 120) + ' W，关键负载合计 ' + round(combined) + ' W。',
            '一次封闭和同期其他负载合计约 ' + round(needed) + ' kJ。' +
              (needed > stored ? '还缺 ' + round(needed - stored) + ' kJ。' : '') +
              '按所有门开足功率直到最慢一扇关闭估算。长时间待机、损失和复位另计。',
          ].join('\n');
        },
      );
    case 'book_spaceflight':
    case 'book_colonization':
      return model(
        '小型石油船能否往返',
        [
          { label: '纯轨道去程', example: 4, ...count },
          { label: '纯轨道回程', example: 4, ...count },
          { label: '起飞次数', example: 1, ...count },
          { label: '着陆次数', example: 1, ...count },
          { label: '机动格数', example: 1, ...count },
        ],
        (values) => {
          const steps = values.reduce((t, k) => t + k, 0),
            p = steps * 45;
          return (
            steps +
            ' 格，石油 ' +
            round(p) +
            ' kg。' +
            (p > 450 ? '超过内储 ' + round(p - 450) + ' kg。' : '还余 ' + round(450 - p) + ' kg 内储空间。') +
            '\n另需氧石 ' +
            round(p / 2) +
            ' kg 或液氧 ' +
            round(p / 4) +
            ' kg。去程和回程填纯轨道格数，起降另计，实际还需核对氧化剂舱和航时。'
          );
        },
      );
    case 'book_niobium_quench':
      return model(
        '铌落入预冷池后，下一批要等多久',
        [
          { label: '一次实际落池的铌 kg', example: 20_000, ...positive },
          { label: '落池前铌温 °C', example: 3276.85, ...temperature },
          { label: '池中液态超级冷却剂 kg', example: 13_000, ...positive },
          { label: '初始液温 °C', example: -60, ...temperature },
          { label: '允许的均温上限 °C', example: 80, ...temperature },
          { label: '冷站实测净搬热 kDTU/s', example: 1800 },
          { label: '取走金属后到下批秒数', example: 8500 },
        ],
        ([mass, hot, liquid, start, limit, rate, delay]) => {
          if (hot >= 4743.85) return invalid('来料温度进入铌的汽化区，先核实物态。');
          if (start <= -271.15 || limit >= 436.85 || start >= limit || hot <= limit)
            return invalid('初温与上限应在超级冷却剂液相内，且初温 < 上限 < 来料温度。');
          // 铌液固两段比热相同。先取出达到均温的铌，冷站只需恢复池液。
          const batch = mass * 0.265, pool = liquid * 8.44;
          const capacity = pool * (limit - start) / (0.265 * (hot - limit));
          const ready = limit - batch * (hot - limit) / pool;
          const rise = (hot - start) * batch / (batch + pool);
          const target = start + rise, heat = rise * pool;
          const first = '均温达到上限时对应约 ' + round(capacity) + ' kg 铌。';
          const needed = ready <= -271.15 ? '此批单靠液池预冷无法守住上限。' :
            '本批入池前液温需不高于 ' + round(ready) + '°C。';
          if (target >= 436.85) return first + needed +
            '\n均温计算已触及冷却剂汽化区，停止外推恢复时间。先隔离并减小批量。';
          return [
            first + needed,
            '理想混合均温约 ' + round(target) + '°C。' +
              (target > limit ? '超过均温上限。' : '未超过均温上限，落点仍可能超温。'),
            '按均温取走金属，液池需排约 ' + round(heat) + ' kDTU 才能回到初温。',
            rate > 0 ? '约需 ' + round(heat / rate) + ' 秒。' +
              (rate * delay >= heat ? '时间够恢复初温。' : '来不及恢复，延长间隔或减小批量。') :
              '净搬热为零，不能据此给出恢复时间。',
            '假设均匀换热、冷媒不变相。未计落料时散热、载体热容、结砖和采掘损失。不把整次喷发量当作落池量。',
          ].join('\n');
        },
      );
    case 'book_steam_return':
      return model(
        '这段时间，汽轮机回水还剩多少散热余量',
        [
          { label: '本段吸汽 kg', example: 852, ...positive },
          { label: '按质量平均的进汽温度 °C', example: 128.49, min: 95, max: 5000 },
          { label: '机组实际工作秒数', example: 428, ...positive },
          { label: '参与机房换热的回水 kg', example: 852 },
          { label: '离开机房时回水均温 °C', example: 99, min: 0, max: 110 },
          { label: '同窗其他净热输入 kDTU', example: 0, max: 1e9 },
        ],
        ([mass, steam, seconds, water, outlet, other]) => {
          const ownHeat = mass * (steam - 95) * 4.179 * 0.1 + 4 * seconds;
          const total = ownHeat + other;
          const required = water > 0 ? 95 + total / (4.179 * water) : null;
          const carried = water * 4.179 * (outlet - 95);
          const balance = carried - total;
          return [
            '估算机身产热 ' + round(ownHeat) + ' kDTU。加上其他热源共 ' + round(total) + ' kDTU。',
            required === null ? '没有参与换热的回水，需另行降温。'
              : '从 95°C 起，需平均升至 ' + round(required) + '°C。' +
                (required >= 100 ? '已触及机身工作上限，不能只靠回水。' : '需再查局部温差和最热时段。'),
            water > 0 && outlet < 95 ? '回水向机房放热 ' + round(-carried) + ' kDTU。'
              : '回水带走 ' + round(carried) + ' kDTU。',
            (balance >= 0 ? '估算余量 ' : '还需带走 ') + round(Math.abs(balance)) + ' kDTU。',
            '按吸入与转化接近平衡、回水保持液态估算。先核对机内和管内存量，再看数轮机身谷底是否升高。',
          ].join('\n');
        },
      );
    case 'book_metal_volcanoes':
      return model(
        '金属火山的单次热冲击',
        [
          { label: '单次金属 kg', example: 300 },
          { label: '单位热量 kDTU/kg', example: 1078 },
          { label: '蒸汽质量 kg', example: 2000, ...positive },
        ],
        ([m, q, v]) =>
          '约 ' +
          round(m * q) +
          ' kDTU。若只由蒸汽吸热，平均升温约 ' +
          round((m * q) / (v * 4.179)) +
          '°C。\n默认值为铁冷至 125°C 的近似估算。局部峰温与背压要实测。',
      );
    case 'book_vent_levels':
      return model(
        '从当前有效层数估算升层或掉层后的产量',
        [
          { label: '当前喷发峰值 kg/s', example: 0.568, ...positive },
          { label: '当前喷出温度 °C', example: 210, ...temperature },
          { label: '现在生效层数', example: 4, ...tuning },
          { label: '计划生效层数', example: 2, ...tuning },
          { label: '每层升温 °C', example: 15, ...positive },
          { label: '单台一批耗材 kg', example: 100, ...positive },
          { label: '单次喷发秒数 ÷ 间隔秒数 %', example: 55.67, ...delivery },
          { label: '活跃季占整个长周期 %', example: 55.98, ...delivery },
        ],
        ([r, t, from, to, step, batch, eruption, season]) => {
          const base = r / (1 + from / 5);
          const baseC = t - from * step;
          if (baseC <= -273.15) return invalid('倒推的零层温度无效。核对当前有效层数、温度与每层增量。');
          const target = base * (1 + to / 5);
          const active = target * eruption / 100;
          const average = active * season / 100;
          const material = batch * to * eruption * season / 10000;
          return (
            '零层峰值 ' + round(base * 1000) + ' g/s、' + round(baseC) + '°C。' +
            to + ' 层峰值 ' + round(target * 1000) + ' g/s、' + round(baseC + step * to) + '°C。\n' +
            '活跃季均产 ' + round(active * 1000) + ' g/s，含休眠均产 ' + round(average * 1000) +
            ' g/s。平均耗材 ' + round(material) + ' kg/周期，同批启动需 ' + round(batch * to) + ' kg。\n' +
            '仅限每层按原始质量加 20%、每批 600 喷发秒的标准泉。假设持续调谐、喷口畅通。相态、储量与实收另查。'
          );
        },
      );
    case 'book_geotuning':
      return model(
        '水泉加层前后的峰值缓冲',
        [
          { label: '原始喷出 kg/s', example: 4.239 },
          { label: '有效层数', example: 1, ...tuning },
          { label: '原温度 °C', example: 110, ...temperature },
          { label: '喷发秒数', example: 338.57 },
          { label: '下游 kg/s', example: 4 },
        ],
        ([r, n, t, d, q]) =>
          '喷出约 ' +
          round(r * (1 + n / 5)) +
          ' kg/s、' +
          round(t + 20 * n) +
          '°C。下游若一直满流，至少暂存 ' +
          round(Math.max(0, r * (1 + n / 5) - q) * d) +
          ' kg。\n按每层质量 +20%、温度 +20°C 的水类配置计算。不能重复叠加已调谐的读数。',
      );
    case 'book_salt_steam':
      return model(
        '盐水全汽化后，三种时间尺度能否收完',
        [
          { label: '已计调谐的盐水峰值 kg/s', example: 13.6293, ...positive },
          { label: '单次喷发秒数', example: 413.879, ...positive },
          { label: '两次开始相隔秒数', example: 628.956, ...positive },
          { label: '活跃季秒数', example: 44284.2, ...positive },
          { label: '含休眠的全年秒数', example: 75163, ...positive },
          { label: '可持续工作的汽轮机数', example: 3, ...count },
          { label: '下游可持续收水 kg/s', example: 6 },
        ],
        ([peak, duration, period, active, year, units, out]) => {
          if (duration > period || active > year) return invalid('喷发时长不能超过起点间隔，活跃季不能比全年长。');
          const vapor = 0.93 * peak, limit = Math.min(2 * units, out);
          const during = vapor * duration / period, annual = during * active / year;
          const surge = Math.max(0, vapor - limit), gain = Math.max(0, vapor * duration - limit * period);
          // 从一次喷发起点、零积压开始。最大值可能在末次完整喷发的末端，也可能在最后的残段。
          const cycles = Math.floor(active / period), remainder = active - cycles * period;
          const fullPeak = cycles ? (cycles - 1) * gain + surge * duration : 0;
          const partialPeak = cycles * gain + surge * Math.min(duration, remainder);
          const storage = Math.max(fullPeak, partialPeak);
          return [
            '一次完整喷发约 ' + round(vapor * duration) + ' kg 蒸汽、' + round(0.07 * peak * duration) + ' kg 盐。',
            '理论蒸汽峰值 ' + round(vapor) + ' kg/s，活跃均值 ' + round(during) + ' kg/s，含休眠年均 ' + round(annual) + ' kg/s。',
            '持续处理上限 ' + round(limit) + ' kg/s。单次积汽峰值 ' + round(surge * duration) +
              ' kg，连停喷间隔算每轮新增积压 ' + round(gain) + ' kg。',
            '活跃季从一次喷发起点、零积压开始，季内最高积汽约 ' + round(storage) + ' kg。',
            limit < annual ? '连年均也接不住，增加处理能力或接受减产。' :
              limit < during ? '年均能收，活跃季会累积。另查跨季存量和喷口背压。' :
              '可跟上活跃均值，仍核实局部背压、机身和停机。',
            '假设全汽化、调谐稳定、吸口全开、汽温充足、下游持续接水。不计初始库存和额外冷凝。',
          ].join('\n');
        },
      );
    case 'book_pump_energy':
      return model(
        '同一段里，付了多少电，送出了多少',
        [
          { label: '泵工作功率 W', example: 240, ...positive },
          { label: '泵额定流量 kg/s', example: 0.5, ...positive },
          { label: '观测游戏秒数', example: 60, ...positive },
          { label: '泵实得电量增量 J', example: 14400, max: 1e10 },
          { label: '同泵所有元素实际入管增量 kg', example: 0.1185, max: 1e8 },
          { label: '期初泵内存量 kg', example: 0.00482 },
          { label: '期末泵内存量 kg', example: 0.00001 },
        ],
        ([watts, kgps, seconds, joules, sent, start, end]) => {
          const taken = sent + end - start;
          if (taken < -1e-6) return invalid('送出量和期末库存不足以解释期初库存。核对读表时刻、单位、元素和额外去路。');
          const reference = watts / kgps;
          return '平均功率 ' + round(joules / seconds) + ' W，平均入管 ' + round(sent * 1000 / seconds) +
            ' g/s，满流耗电参考 ' + round(reference) + ' J/kg。' +
            (sent > 0 ? '\n每千克入管耗电 ' + round(joules / sent) + ' J，是参考的 ' +
              round(joules / sent / reference) + ' 倍。' : '\n没有实际入管量，本段不能计算每千克交付耗电。') +
            '\n若只有这一个出口，估计从环境吸入 ' + round(Math.max(0, taken) * 1000) + ' g。' +
            (taken > 1e-6 ? '每千克吸入约耗电 ' + round(joules / taken) + ' J。' : '未见可分辨的净吸入。') +
            (joules === 0 && sent > 0 ? '有交付却没有新增电量，查期初存量和计量起点。' : '') +
            '\n检查同代计量和在途包。对齐喷发、库存与温度后再比改造前后。';
        },
      );
    case 'book_gas_priority':
      return model(
        '一次喷发的积气与休眠保供',
        [
          { label: '喷发峰值 g/s', example: 579.2058 },
          { label: '喷发持续秒数', example: 179.414688 },
          { label: '喷发期泵的有效净抽量 g/s', example: 500 },
          { label: '含休眠的理论年均 g/s', example: 167.74 },
          { label: '关键负荷均耗 g/s', example: 110 },
          { label: '最长连续断供周期数', example: 57.09 },
          { label: '关键端可用库存 kg', example: 750 },
        ],
        ([peak, duration, net, annual, base, gap, reserve]) => {
          if (annual > peak) return invalid('同一喷孔的年均不应高于喷发峰值。检查单位及调谐状态。');
          const headroom = Math.max(peak - net, 0) * duration / 1000;
          const need = base * gap * 600 / 1000;
          return [
            '理论单次喷出 ' + round(peak * duration / 1000) + ' kg，热端至少留 ' + round(headroom) + ' kg 可用余量。',
            '关键端需备 ' + round(need) + ' kg，折合至少 ' + Math.ceil(need / 1000) + ' 座 1,000 kg 标准库的容量。',
            reserve < need ? '现有库存还缺 ' + round(need - reserve) + ' kg。' : '现有库存覆盖这段断供，余 ' + round(reserve - need) + ' kg。',
            annual < base
              ? '年均还缺 ' + round(base - annual) + ' g/s，增加库存不能补长期缺口。'
              : '扣除关键端后年均至多余 ' + round(annual - base) + ' g/s。',
            '假设单一纯气源。格压、停泵、在途和额外应急储备另算。未连到关键端的库不能计入库存。',
          ].join('\n');
        },
      );
    case 'book_carbon_vent':
      return model(
        '气泵这段时间送出了多少气，分到了多少电',
        [
          { label: '观察秒数', example: 95.58, ...positive },
          { label: '气泵实际送入管道 kg', example: 0.08907 },
          { label: '设备获电或估计耗电 J', example: 22939.2 },
          { label: '工作功率 W', example: 240, ...positive },
          { label: '额定抽气 kg/s', example: 0.5, ...positive },
          { label: '电量来源，估计 0、实测 1', example: 0, ...count, max: 1 },
        ],
        ([seconds, mass, joules, power, rate, measured]) => {
          const equivalent = joules / power;
          const caution = equivalent > seconds + 0.21 || mass > rate * equivalent + 0.00001;
          return [
            '实际平均出管 ' + round(mass * 1000 / seconds) + ' g/s，折合整窗额定量的 ' +
              round(mass * 100 / (rate * seconds)) + '%。',
            (measured ? '实测获电 ' : '估计耗电 ') + round(joules / 1000) + ' kJ，按所填功率折合满功率 ' +
              round(equivalent) + ' 秒。',
            mass === 0 ? '没有送气，不能算每千克耗电。' :
              '每千克对应 ' + round(joules / (1000 * mass)) + ' kJ。',
            caution ? '检查表的起止时刻、设备功率和泵内余气。不能把超出本窗折算量的部分解释成超额抽气。' :
              '仅适用于本窗。排除泵内余气和短时抖动后再比较。估计电量只能得到估计成本。',
          ].join('\n');
        },
      );
    case 'book_water_vents':
    case 'book_other_vents':
      return model(
        '单次喷发量与峰值缓冲',
        [
          { label: '实测速率 kg/s', example: 4.239 },
          { label: '喷发秒数', example: 338.57 },
          { label: '下游 kg/s', example: 4 },
        ],
        ([rate, time, out]) =>
          '本次名义喷出 ' +
          round(rate * time) +
          ' kg。下游全程可用时，至少要暂存 ' +
          round(Math.max(0, rate - out) * time) +
          ' kg。\n还须计入冷启动、局部背压和现有占用，休眠储量另算。',
      );
    case 'book_first_five':
      return model(
        '今天还能等多久再开第一批田',
        [
          { label: '能按时吃到的现有食物 kcal', example: 12000 },
          { label: '这组居民合计消耗 kcal/周期', example: 3000, ...positive },
          { label: '开工至种下所需周期', example: 0.5 },
          { label: '种下至成熟周期', example: 3, ...positive },
          { label: '收获、加工和送达周期', example: 0.5 },
          { label: '希望保留的应急周期', example: 1 },
        ],
        ([food, burn, preparation, growth, deliveryTime, reserve]) => {
          const coverage = food / burn;
          const first = preparation + growth + deliveryTime;
          const gap = (first + reserve) * burn - food;
          return [
            '库存可撑约 ' + round(coverage) + ' 周期。现在开工，首批预计 ' + round(first) + ' 周期后送到。',
            gap > 1e-7
              ? '计入应急量还缺 ' + round(gap) + ' kcal。立即开工，同时找过渡口粮。'
              : gap < -1e-7
                ? '计入应急量，开工余量约 ' + round(-gap / burn) + ' 周期。建议先种一批，别等吃完。'
                : '刚好覆盖首批和应急量，现在要开工。',
            '未计未来野食。另查个人禁食、当天饥饿和首批之后的持续产量。',
          ].join('\n');
        },
      );
    case 'book_meal_growth':
      return model(
        '这一餐够不够长到下一次修剪',
        [
          { label: '同一成体，起始进度 %', example: 72, ...percent },
          { label: '未修剪，结束进度 %', example: 74, ...percent },
          { label: '两次读数之间的模拟秒', example: 120, ...positive },
          { label: '结束时尚有生长效果的秒数', example: 450 },
          { label: '下一餐合格热量（动物口径 kcal）', example: 800 },
          { label: '生长组件 kcal/周期，非口粮热量', example: 800, ...positive },
          { label: '标称长满周期数', example: 10, ...positive },
        ],
        ([start, end, seconds, remaining, intake, daily, cycles]) => {
          if (end < start) return invalid('进度回落了。检查目标、修剪记录、成长阶段，另取一段不跨重置的样本。');
          const extra = intake / daily * 600;
          const available = remaining + extra;
          const points = (end - start) / seconds * 600;
          const intro = '这一餐预计增加 ' + round(extra) + ' 秒。连同已有余时约 ' + round(available) +
            ' 秒。无停顿按标称速度，每周期长 ' + round(100 / cycles) + ' 个百分点。\n';
          if (end === 100) return intro + '进度已到 100%，查 fullyGrown、站点目标和完成记录。等待期间的时间不能用来估再生速度。';
          if (points <= 0) return intro + '本段未见增长，无法估计到站时间。查指定食物、效果、年龄、状态和取样精度。';
          const need = (100 - end) / points * 600;
          const short = Math.max(0, need - available);
          return intro + '实测每周期长 ' + round(points) + ' 个百分点。按这个速度还要 ' + round(need) + ' 秒。' +
            (short > 0.00001 ? '效果还差 ' + round(short) + ' 秒，折合约 ' + round(short / 600 * daily) + ' 合格 kcal。' :
              '预计覆盖到长满。') +
            '\n只外推同一状态和速度的连续生长期。要实测能否及时再次进食，另计等待修剪、转运和入库。';
        },
      );
    case 'book_drecko_split':
      return model(
        '同一只成体的修剪量和实际再生',
        [
          { label: '起始鳞片进度 %', example: 100, ...percent },
          { label: '结束鳞片进度 %', example: 0, ...percent },
          { label: '已核实的满剪次数', example: 1, ...count },
          { label: '每次满剪出料 kg', example: 150, ...positive },
          { label: '前后相隔模拟秒', example: 600, ...positive },
        ],
        ([start, end, cuts, kg, seconds]) => {
          const points = cuts * 100 + (end - start);
          if (points < 0) return invalid('进度下降却没有修剪。核对漏记、换号、变种和时间顺序。');
          return [
            '本段满剪出料 ' + round(cuts * kg) + ' kg，鳞片累计再生 ' + round(points) + ' 个百分点。',
            '再生量折合约 ' + round((points * kg * 6) / seconds) + ' kg/周期，不能当作已送达量。',
            points === 0
              ? (end === 100 ? '一直满鳞，先查站点与牧民。' : '未见再生。先查气氛、幸福度与饱食，再延长观察。')
              : '只算同一成体。等待修剪、断粮和气氛变化都会影响外推。',
          ].join('\n');
        },
      );
    case 'book_feed_reserve':
      return model(
        '一只动物距下一批饲料还差多少',
        [
          { label: '计划消耗 kcal/周期', example: 1300, ...positive },
          { label: '体内已存 kcal', example: 492 },
          { label: '另有随时能吃的专属库存 kcal', example: 0 },
          { label: '正常结果需几周期', example: 3, ...positive },
          { label: '最快会送达的这批果实进度 %', example: 36, ...percent },
          { label: '另需等待的模拟秒', example: 0 },
          { label: '每份饲料可食 kcal', example: 325, ...positive },
        ],
        ([rate, held, stockNow, cycles, progress, extra, portion]) => {
          const time = (cycles * (100 - progress) * 600) / 100 + extra;
          const available = held + stockNow;
          const demand = (rate * time) / 600;
          const gap = demand - available;
          const units = Math.ceil(gap / portion);
          if (gap > 1e-7 && !Number.isSafeInteger(units)) return invalid('检查饲料单位，份数超过可精确计算的范围。');
          return [
            '体内约够 ' + round(held * 600 / rate) + ' 秒，含现货约够 ' + round(available * 600 / rate) + ' 秒。',
            '等到下一批约 ' + round(time) + ' 秒，需 ' + round(demand) + ' kcal。',
            gap > 1e-7
              ? '还缺约 ' + round(gap) + ' kcal，至少补 ' + units + ' 份。'
              : gap < -1e-7 ? '到时约剩 ' + round(-gap) + ' kcal。' : '刚好用尽，没留取食余量。',
            (held === 0 ? '体内已经空了，先核实能否立即吃到。' : '') +
              '只算到首次送达。停长、抢食或代谢改变时重算，长期供需另查。',
          ].join('\n');
        },
      );
    case 'book_automation_timing':
      return model(
        '同一过滤或缓冲设置在两段时窗中的折算',
        [
          { label: '第一段模拟时差 s', example: 20, ...positive },
          { label: '第一段名义逻辑时差 s', example: 20 },
          { label: '第二段模拟时差 s', example: 20, ...positive },
          { label: '第二段名义逻辑时差 s', example: 60 },
          { label: '门设置延时 s', example: 6, min: 0.1, max: 200 },
        ],
        ([first, logic1, second, logic2, delay]) => {
          if (!Number.isInteger(delay * 10)) return invalid('门设置按 0.1 秒调整。');
          const a = logic1 / first, b = logic2 / second;
          const row = (label, ratio) => ratio > 0
            ? label + '每模拟秒约 ' + round(ratio) + ' 名义秒，配置延时折合约 ' + round(delay / ratio) + ' 模拟秒。'
            : label + '未测到名义时差，无法折算。检查是否有逻辑更新和有效起止读数。';
          return [
            row('第一段', a), row('第二段', b),
            a && b ? '两段折算相差约 ' + round(Math.abs(delay / a - delay / b)) + ' 模拟秒。' : '缺少有效对照。',
            '各段须取同会话、同计数段的两次差。未计输入重置、取整、传播和机械动作，勿据此保证安全间隔。',
          ].join('\n');
        },
      );
    case 'book_liquid_batch':
      return model(
        '本次过阀量和接收端实收能否对上',
        [
          { label: '本批设定上限 kg', example: 50, ...positive },
          { label: '实际过阀 kg', example: 60 },
          { label: '起点阀后存量 kg', example: 10 },
          { label: '终点阀后存量 kg', example: 20 },
          { label: '同期旁路分走 kg', example: 0 },
          { label: '目标端实收 kg', example: 50 },
          { label: '可接受误差 kg', example: 0.01 },
        ],
        ([cap, passed, before, after, side, received, tolerance]) => {
          const expected = before + passed - after - side;
          const gap = expected - received;
          const d = passed - cap;
          return [
            '实际过阀 ' + round(passed) + ' kg，' + (Math.abs(d) <= tolerance + 1e-9 ? '在上限误差内。' :
              (d > 0 ? '比上限多 ' : '比上限少 ') + round(Math.abs(d)) + ' kg。'),
            '按管存变化和分流，目标端应收 ' + round(expected) + ' kg，实收 ' + round(received) + ' kg。',
            expected < -tolerance - 1e-9
              ? '推算为负，检查边界、其他入口与计时窗口。'
              : Math.abs(gap) <= tolerance + 1e-9
                ? '收支在误差内。仍要单独核对上限与复位期间的通过量。'
                : (gap > 0 ? '还差 ' : '多收 ') + round(Math.abs(gap)) + ' kg，检查滞留、泄漏、其他来料与取样相位。',
            '仅算一个计量阀的一个批次，不能用复位后的面板读数代替实际过阀量。',
          ].join('\n');
        },
      );
    case 'book_aquatuner_bypass':
      return model(
        '一台液冷机，多少冷媒真的进机',
        [
          { label: '同表同一段模拟秒数', example: 160.41, ...positive },
          { label: '所有上游实际流进入口格 kg', example: 1480 },
          { label: '从入口格沿管路继续旁通 kg', example: 120 },
          { label: '入口管格开始时 kg', example: 0, max: 10 },
          { label: '入口管格结束时 kg', example: 0, max: 10 },
          { label: '独立出口第一格向下游送出 kg', example: 1360 },
          { label: '冷媒比热 kDTU/(kg·K)', example: 8.44, ...positive, max: 100 },
          { label: '此台实收电量 J', example: 178080, max: 1e12 },
        ],
        ([seconds, into, bypass, start, finish, sent, cp, joules]) => {
          const net = into + start - finish - bypass;
          if (net < -0.00001)
            return invalid('入口流入和原有存量不够解释分流与末存。核对测点、时间窗与漏掉的入口。');
          const mass = Math.max(0, net), rate = mass / seconds, heat = mass * cp * 14;
          const gap = mass - sent;
          const balance = Math.abs(gap) <= 0.00001 ? '进机与出口外送相符。' :
            '进机减外送 ' + round(gap) + ' kg，另核机内、出口格和中途支路的存量变化。';
          const power = joules / seconds;
          const note = ((mass > 0 && joules === 0) || power > 1200.01 || rate > 10.001) ?
            '短时读数与连续额定条件不符，查储液、供电节拍、旁路和模组后换长窗复测。' :
            '额定 1200 W 只供对照。用电比例不保证同等比例的进机量。';
          return '按单入口守恒，交给液冷机 ' + round(mass) + ' kg，平均 ' + round(rate) + ' kg/s。' + balance +
            '\n若这些液体各降 14°C，理论搬热 ' + round(heat) + ' kDTU，平均 ' + round(heat / seconds) +
            ' kDTU/s。同期平均供电 ' + round(power) + ' W。' + note +
            '\n只适用同相同介质、入口仅能进机或走所测旁通的情况。保护对象还要另量。';
        },
      );
    case 'book_pipe_balance':
      return model(
        '管内存量改变时，流体带走多少热',
        [
          { label: '两次读取间隔秒', example: 20, ...positive },
          { label: '同一流体比热 kDTU/(kg·K)', example: 4.179, ...positive },
          { label: 'A 流出质量差 kg', example: 200 },
          { label: 'A 流出累计差 kg·K', example: 60_000, max: 1e12 },
          { label: 'B 流出质量差 kg', example: 190 },
          { label: 'B 流出累计差 kg·K', example: 57_950, max: 1e12 },
          { label: '管内质量变化 kg', example: 10, min: -1e6 },
          { label: '管内存量变化 kg·K', example: 3060, min: -1e12, max: 1e12 },
        ],
        ([time, heat, input, incoming, output, outgoing, stockKg, stockKgK]) => {
          if ((input === 0) !== (incoming === 0) || (output === 0) !== (outgoing === 0))
            return invalid('流出质量和 kg·K 须同时为零或同时为正。');
          const residual = stockKg + output - input;
          if (Math.abs(residual) > 0.0001)
            return invalid('质量差未闭合，管内变化加出减入为 ' + round(residual) + ' kg。按原精度核查旁支、流向、表号和计量时段。');
          const energy = (outgoing - incoming + stockKgK) * heat;
          const direction = energy > 0 ? '净吸热' : energy < 0 ? '净放热' : '未见净热量变化';
          const mean = (kg, kgK) => kg > 0 ? round(kgK / kg - 273.15) + '°C' : '没有相邻出流';
          return [
            '入段均温 ' + mean(input, incoming) + '。出段均温 ' + mean(output, outgoing) + '。',
            '计入管内存量变化，流体' + direction + ' ' + round(Math.abs(energy)) +
              ' kDTU，折合 ' + round(Math.abs(energy) / time) + ' kDTU/s。',
            '质量核对容差 0.0001 kg。只适合同一流体、无相变与额外进出口的可核实区间。数值很小时先复测，不把净量全归给一面墙。',
          ].join('\n');
        },
      );
    case 'book_coolant_delay':
      return model(
        '从冷机出口到温敏对象，这一阵经历了多久',
        [
          { label: '路径管格数，含两端', example: 105, ...stock },
          { label: '路径跨桥次数', example: 4, ...count },
          { label: '出口首见低温 秒', example: 395.39 },
          { label: '本轮冷机停下 秒', example: 417.79 },
          { label: '远端首见低温 秒', example: 498.57 },
          { label: '对象反应时刻 秒', example: 546.55 },
        ],
        ([cells, bridges, begin, stop, end, touch]) => {
          if (bridges >= cells) return invalid('跨桥数不能超过管格之间的连接数。');
          if (end < begin || touch < end || stop < begin) return invalid('核对同一阵的读数。出口先见低温，再看远端和对象。停机不能早于出口起点。');
          const wait = touch - stop;
          return [
            '普通相邻连接 ' + (cells - 1 - bridges) + ' 次，另跨桥 ' + bridges + ' 次。',
            '出口到远端 ' + round(end - begin) + ' 秒，远端到对象反应 ' + round(touch - end) + ' 秒。',
            wait > 0 ? '停机后又过 ' + round(wait) + ' 秒才看到反应。' :
              wait < 0 ? '对象在停机前 ' + round(-wait) + ' 秒已有反应。' : '对象反应与停机在同一读数时刻。',
            '仅算已匹配的一阵。恢复、另一端升温和再次开机要继续查。',
          ].join('\n');
        },
      );
    case 'book_feed_substitution':
      return model(
        '扣掉已备的主料，还要发多少备用料',
        [
          { label: '待补缺口 kcal', example: 2489 },
          { label: '有把握及时吃到的主料 kg', example: 1 },
          { label: '主料 kcal/kg', example: 325, ...positive },
          { label: '备用料 kcal/kg', example: 1840, ...positive },
          { label: '备用料送到并吃下比例 %', example: 100, ...delivery },
          { label: '可调出的备用料 kg', example: 3 },
        ],
        ([need, mass, energy, spare, efficiency, stockMass]) => {
          const used = Math.min(need, mass * energy);
          const gap = need - used;
          const required = gap * 100 / (spare * efficiency);
          const kgUp = (/** @type {number} */ n) => Math.ceil(n * 1000 * (1 - 4 * Number.EPSILON)) / 1000;
          const missing = Math.max(0, kgUp(required) - stockMass);
          return [
            '主料抵扣 ' + round(used) + ' kcal，尚差 ' + round(gap) + ' kcal。',
            gap === 0 ? '主料已够，无须另发备用料。' :
              '备用料需发 ' + kgUp(required) + ' kg，若整千克发料则备 ' + round(Math.ceil(kgUp(required))) + ' kg。',
            missing > Number.EPSILON * 4 * required ? '按质量还缺 ' + kgUp(missing) + ' kg，需再找来源。' :
              '可调质量足够。若只能整份搬运，另核份量和总份数。',
            '需发量按克向上取整。仅适用于按质量吃的物资，首顿仍须按时送达。',
          ].join('\n');
        },
      );
    case 'book_ranch_feed':
      return model(
        '满负荷尖块兽与叶块兽的漫花果缺口',
        [
          { label: '需供养的成兽数', example: 1, ...stock },
          { label: '已长成的普通栽培侧藤段数', example: 9, ...count },
          { label: '其中停止结果的段数', example: 2, ...count },
          { label: '余下侧藤产出留给这些动物的比例 %', example: 100, ...percent },
          { label: '其他稳定送达的可食饲料 kcal/周期', example: 0 },
        ],
        ([adults, branches, stopped, share, extra]) => {
          if (stopped > branches) return invalid('停止结果的段数不能超过已长成的侧藤数。');
          const productive = branches - stopped;
          const required = 1300 * adults;
          const supply = (325 * productive * share) / 300 + extra;
          const gap = required - supply;
          const minimum = share === 0 ? null : Math.ceil((Math.max(0, required - extra) * 300) / (325 * share));
          return [
            '每周期需 ' + round(required) + ' kcal。' + productive + ' 段可结果，含外援可得约 ' + round(supply) + ' kcal。',
            gap > 1e-7
              ? '短缺约 ' + round(gap) + ' kcal/周期。' + (minimum == null
                ? '先解决取食或分流。到嘴率为零，扩种无效。'
                : '按相同交付率，至少还需 ' + (minimum - productive) + ' 段正常结果的侧藤。')
              : gap < -1e-7 ? '理论富余约 ' + round(-gap) + ' kcal/周期。' : '刚够满负荷消耗，没有损失余量。',
            '每三周期一果，每果 325 kcal。另查首收、实际进食和补种期间的库存。',
          ].join('\n');
        },
      );
    case 'book_electrolysis_balance':
      return model(
        '一周期同时供氧和供氢的用水与富余量',
        [
          { label: '需净补氧 kg/周期', example: 600 },
          { label: '需净补氢 kg/周期', example: 224 },
          { label: '已接通电解器台数', example: 4, ...count },
          { label: '预计可开机时间 %', example: 90, ...percent },
          { label: '能分配给电解器的水 kg/周期', example: 2200 },
        ],
        ([oxygen, hydrogen, units, uptime, water]) => {
          const forOxygen = (oxygen * 1000) / 888;
          const forHydrogen = (hydrogen * 1000) / 112;
          const need = Math.max(forOxygen, forHydrogen);
          const machineLimit = (units * uptime * 600) / 100;
          const actual = Math.min(need, machineLimit, water);
          const balance = (label, kg) => label + (kg < -1e-7
            ? '缺 ' + round(-kg) + ' kg'
            : kg > 1e-7 ? '多 ' + round(kg) + ' kg 要安排去处' : '刚好满足');
          const main = Math.abs(forOxygen - forHydrogen) < 1e-7 ? '两路比例相符' :
            forOxygen > forHydrogen ? '由氧需求决定' : '由氢需求决定';
          return [
            '本周期目标用水约 ' + round(need) + ' kg，' + main + '。',
            '受台数、工时和供水限制，按目标可电解 ' + round(actual) + ' kg。' +
              balance('氧', actual * 0.888 - oxygen) + '，' + balance('氢', actual * 0.112 - hydrogen) + '。',
            '按满效率估算。未计库存搬运、停机保护、抽气瓶颈、液化损失和电力。',
          ].join('\n');
        },
      );
    case 'book_large_base':
      return model(
        '考虑楼上楼下的邻居，搬哪一层才有用',
        [
          { label: 'A 下层目标 °C', example: -40, ...temperature },
          { label: 'B 中层目标 °C', example: 40, ...temperature },
          { label: 'C 上层目标 °C', example: -20, ...temperature },
          { label: '下方邻区 °C', example: -40, ...temperature },
          { label: '上方邻区 °C', example: 35, ...temperature },
          { label: '下外墙接触比例 %', example: 100, ...percent },
          { label: '上外墙接触比例 %', example: 100, ...percent },
          { label: '固定位置 0 无、1 下、2 中、3 上', example: 0, integer: true, max: 3 },
        ],
        values => {
          const { current, best, layouts, ties } = rankThermalLayouts(values);
          const saved = current.score - best.score;
          return [
            '自下而上 ABC，两道内墙温差之和 ' + round(current.inside) + '°C，加上外侧折算 ' +
              round(current.outside) + '°C，共 ' + round(current.score) + '°C。',
            '可选 ' + layouts.length + ' 种顺序，最低值有 ' + ties + ' 种。' + (best.moved
              ? '可试 ' + best.order + '，折算合计 ' + round(best.score) + '°C，少 ' + round(saved) +
                '°C。涉及 ' + best.moved + ' 层，先查绕行、改管和种群转移。'
              : '保留原位，换序不再降低合计值。'),
            '只作同构等长内墙的比较。外墙按接触比例折算，不计材料、物料和设备。温差不能换算成电费。',
          ].join('\n');
        },
      );
    case 'book_liquid_locks':
      return model(
        '双 U 液封的材料与调温量',
        [
          { label: '用料相同的双 U 门数', example: 4, ...stock },
          { label: '每对左槽全部液体 kg', example: 2400, ...positive },
          { label: '每对右槽全部液体 kg', example: 2400, ...positive },
          { label: '每对两槽中超级冷却剂合计 kg', example: 4800 },
          { label: '未占用超级冷却剂库存 kg', example: 0 },
          { label: '另需留给设备与回路的新增量 kg', example: 0 },
          { label: '门内超级冷却剂拟改变的温差绝对值 °C', example: 10 },
        ],
        ([pairs, left, right, coolant, stockKg, reserve, delta]) => {
          if (coolant > left + right + 1e-8) return invalid('每对的超级冷却剂不能超过两槽液体总量。');
          const total = (left + right) * pairs, used = pairs * coolant;
          const missing = Math.max(0, used + reserve - stockKg);
          const batches = Math.ceil((missing - 1e-8) / 100);
          return [
            '门内液体共 ' + round(total) + ' kg，其中超级冷却剂 ' + round(used) + ' kg。',
            '计入另留用量后还缺 ' + round(missing) + ' kg，乳化器需 ' + batches + ' 批。' +
              '富勒烯 ' + round(batches) + ' kg，金与石油各 ' + round(batches * 49.5) + ' kg。',
            '若门内超级冷却剂全部变温 ' + round(delta) + '°C，显热变化量约 ' +
              round(used * 8.44 * delta / 1000) + ' MDTU。其他液体、墙体和通行负荷另计。',
            '只核算用量。液格位置、相变余量、真空和通行需在现场确认。',
          ].join('\n');
        },
      );
    case 'book_pool_inventory':
      return model(
        '一批同种流体要多久才降到目标',
        [
          { label: '已确认质量 kg', example: 2100, ...positive, max: 100000000 },
          { label: '比热 DTU/(g·K)', example: 4.179, ...positive },
          { label: '质量加权均温 °C', example: 58, ...temperature },
          { label: '降温目标 °C', example: 40, ...temperature },
          { label: '开机时实测移热 kDTU/s', example: 204 },
          { label: '有效运行占比 %', example: 100, ...percent },
          { label: '外部持续输入 kDTU/s', example: 24 },
        ],
        ([mass, shc, t, goal, active, duty, load]) => {
          const capacity = mass * shc;
          const energy = capacity * Math.max(0, t - goal);
          const net = active * duty / 100 - load;
          const time = net > 0 ? energy / net : 0;
          return [
            '这批流体的热容约 ' + round(capacity) + ' kDTU/K。按均温需移走 ' + round(energy) + ' kDTU。',
            '平均净移热 ' + round(net) + ' kDTU/s。' +
              (energy === 0 ? '均温已不高于目标，另查最热点和回温。' :
                net <= 0 ? '当前无法持续降温，先降热负荷或恢复冷源。' :
                '约需 ' + round(time) + ' 秒，折合 ' + round(time / 600) + ' 周期。'),
            '仅适用于质量固定、温度读全且不跨相变的同种流体。若使用实测净值，占比填 100，外部输入填 0。',
          ].join('\n');
        },
      );
    case 'book_thermal_zoning':
      return model(
        '三层牧场怎样排列',
        [
          { label: '下层 A 的目标环境温度 °C', example: -15, ...temperature },
          { label: '中层 B 的目标环境温度 °C', example: 40, ...temperature },
          { label: '上层 C 的目标环境温度 °C', example: -10, ...temperature },
        ],
        ([a, b, c]) => {
          const lower = Math.abs(a - b), upper = Math.abs(b - c);
          const sorted = [a, b, c].sort((x, y) => x - y);
          const span = sorted[2] - sorted[0];
          const order = a <= c ? sorted : sorted.reverse();
          const extra = lower + upper - span;
          return (
            '当前下、中层相差 ' + round(lower) + '°C，中、上层相差 ' + round(upper) +
            '°C，两处绝对温差之和为 ' + round(lower + upper) + '°C。\n' +
            (extra > 1e-8
              ? '可试自下而上 ' + order.map((v) => round(v) + '°C').join(' → ') +
                '，温差之和降至 ' + round(span) + '°C，少 ' + round(extra) + '°C。'
              : '中间温度已位于两端之间。单靠换序不会再减小温差之和。') +
            '只比较两道等长、同构的内墙。外墙、通道、管线与物流另算，温差之和不能换算成节电比例。'
          );
        },
      );
    case 'book_ranch_stack':
      return model(
        '四层牧场中只换一对，能少多少冷热接触',
        [
          { label: 'A 原底层目标 °C', example: -25, ...temperature },
          { label: 'B 原第二层目标 °C', example: 25, ...temperature },
          { label: 'C 原第三层目标 °C', example: -20, ...temperature },
          { label: 'D 原顶层目标 °C', example: 30, ...temperature },
          { label: '一二层间同类共墙长度，格', example: 24, ...count },
          { label: '二三层间同类共墙长度，格', example: 24, ...count },
          { label: '三四层间同类共墙长度，格', example: 24, ...count },
          { label: '锁定原位层号，自下而上 1–4，0 为不限', example: 0, ...count, max: 4 },
        ],
        ([a, b, c, d, lower, middle, upper, lock]) => {
          const temps = [a,b,c,d], lengths = [lower,middle,upper], original = [0,1,2,3];
          const options = [];
          for (const i of original) for (const j of original) for (const k of original) for (const l of original) {
            const ids = [i,j,k,l];
            if (new Set(ids).size < 4 || (lock && ids[lock-1] !== lock-1)) continue;
            const parts = lengths.map((n,p) => n * Math.abs(temps[ids[p]] - temps[ids[p+1]]));
            const moved = ids.filter((id,p) => id !== p).length;
            options.push({order:ids.map(id=>'ABCD'[id]).join(''), parts,
              score:parts[0]+parts[1]+parts[2], moved});
          }
          const old = options[0];
          options.sort((x,y) => x.score-y.score || x.moved-y.moved);
          const one = options.find(v=>v.moved<=2), best = options[0];
          const first = '自下向上 ABCD，三处温差乘长度分别为 ' + old.parts.map(round).join('、') +
            ' 格·K，合计 ' + round(old.score) + ' 格·K。';
          const single = one && one.score < old.score - 1e-8
            ? '换一对可试 ' + one.order + '，降至 ' + round(one.score) + ' 格·K。'
            : '没有只换一对就能降低总数的排法。';
          const full = best.score < old.score - 1e-8
            ? '符合锁定条件的最低值 ' + round(best.score) + ' 格·K，可试 ' + best.order + '。'
            : '现有顺序已到本项最低值，优先查过墙管、热货和开门。';
          return first + '\n' + single + full + '\n只比较相同构造和介质的共墙。没有计入外侧邻居、换热桥与搬迁成本，不能据此算热流或节电。';
        },
      );
    case 'book_exposure_shift':
      return model(
        '把同一批成体的站位和温度图交叉比较',
        [
          { label: '身份与取温均可复核的成体数', example: 20, ...stock },
          { label: 'A 原站位在原图的外温 °C', example: -23.61, ...temperature },
          { label: 'B 原站位在新图的外温 °C', example: -20.76, ...temperature },
          { label: 'C 新站位在原图的外温 °C', example: -12.89, ...temperature },
          { label: 'D 新站位在新图的外温 °C', example: -7.54, ...temperature },
          { label: '原体温 °C', example: 51.91, ...temperature },
          { label: '新体温 °C', example: 51.99, ...temperature },
        ],
        ([n, a, b, c, d, oldBody, newBody]) => {
          const field = ((b - a) + (d - c)) / 2;
          const position = ((c - a) + (d - b)) / 2;
          const cancel = field * position < -1e-8;
          return n + ' 只配对成体，外温变化 ' + round(d - a) + '°C，体温变化 ' + round(newBody - oldBody) + '°C。' +
            '\n按原、新两种站位，换图分别贡献 ' + round(b - a) + '°C 和 ' + round(d - c) +
            '°C。两条路径平均，格温项 ' + round(field) + '°C，站位项 ' + round(position) + '°C。' +
            (cancel ? '两项方向相反。检查固定热点是否被走位掩盖。' : '') +
            '\n所有输入须取同一组个体、同一种统计量。分别看固定格温和个体受伤情况。两项都不能直接折算冷量。';
        },
      );
    case 'book_thermal_footprint':
      return model(
        '非全真空的完整占地，按每项等权算外温',
        [
          { label: '常见介质格数', example: 2, ...stock },
          { label: '这些格的均温 °C', example: -13.43, ...temperature },
          { label: '其余格数', example: 2, ...count },
          { label: '其余格均温 °C', example: -272.15, ...temperature },
          { label: '生存下限 °C', example: -100, ...temperature },
          { label: '生存上限 °C', example: 100, ...temperature },
        ],
        ([a, t, b, u, low, high]) => {
          if (low >= high) return invalid('生存下限须低于上限。');
          const mean = (a * t + b * u) / (a + b);
          const distance = Math.min(mean - low, high - mean);
          return [
            round(a + b) + ' 个占地样本，外温约 ' + round(mean) + '°C。',
            Math.abs(distance) < 0.005 ? '贴近生存边界，复查原始读数与效果。' :
              distance > 0 ? '在生存范围内，最近边界相差 ' + round(distance) + '°C。' :
                (mean < low ? '低于下限 ' : '高于上限 ') + round(-distance) + '°C。',
            '完整占地才可估算。真空与虚空格要代入体温。另查血量、效果和体温舒适度。',
          ].join('\n');
        },
      );
    case 'book_ranch_climate':
      return model(
        '两项环境温度要求能否共用一条支路',
        [
          { label: '甲的最低环境温度 °C', example: 10, ...temperature },
          { label: '甲的最高环境温度 °C', example: 30, ...temperature },
          { label: '乙的最低环境温度 °C', example: 22, ...temperature },
          { label: '乙的最高环境温度 °C', example: 65, ...temperature },
          { label: '上下各留裕量 °C', example: 2 },
        ],
        ([a, b, c, d, margin]) => {
          if (b <= a || d <= c) return invalid('每项的上限都要高于下限。');
          const low = Math.max(a, c), high = Math.min(b, d);
          const note = '动物体温、灌溉液温和传感器阈值需单独核对。';
          if (low >= high) return '没有可调节的共同温区。拆成独立温区，或把饲料移到邻室。' + note;
          const base = '两项环境温区重合于 ' + round(low) + ' 至 ' + round(high) + '°C。';
          if (2 * margin >= high - low) return base + '扣除两端裕量后没有调节空间，宜拆分支路。' + note;
          return base + '候选工作带为 ' + round(low + margin) + ' 至 ' + round(high - margin) +
            '°C。还要实测最冷与最热点。' + note;
        },
      );
    case 'book_snow_workshop':
      return model(
        '单件水、雪或冰还需加工多久',
        [
          { label: '加工仓内单件质量，kg', example: 60, min: 0.1, max: 60 },
          { label: '该件当前温度，°C', example: 64.6872, ...temperature },
          { label: '仍是水填 0，已是雪或冰填 1', example: 0, ...count, max: 1 },
          { label: '成品仓满填 1，未满填 0', example: 0, ...count, max: 1 },
          { label: '确认持续加工填 1，否则填 0', example: 1, ...count, max: 1 },
        ],
        ([mass, temp, solid, full, active]) => {
          if (solid ? temp > 0 : temp < -0.65 || temp >= 100)
            return '物态与正常加工温度不合，查仓位、摄氏度和转相后再读。';
          const heat = solid ? Math.max(temp + 20, 0) * 2.05 : (temp + 0.65) * 4.179 + 19.35 * 2.05;
          const seconds = mass * heat / 80;
          const part = seconds > 0 ?
            (solid ? '剩固态降温。' : '含水和固态两段。') +
            '剩余取电约 ' + round(seconds) + ' 秒，约 ' + round(seconds * 0.24) + ' kJ。' :
            '这件已到目标温度，先查是否转入成品仓。';
          if (full) return part + '成品仓已满，核对出货，暂不排交付。';
          if (!active) return part + '未确认持续加工，核对供电与控制，暂不排交付。';
          return part + '按 U60 单件连续加工估计，不含等料、空转、装载与送达。';
        },
      );
    case 'book_nectar_grove':
      return model(
        '一棵糖心树能产多少花蜜',
        [
          ...['左下', '左上', '中上', '右上', '右下'].map((where, i) =>
            ({ label: where + '成熟健康枝照度，lx，缺枝填 0', example: i === 4 ? 5000 : 12000, ...count })),
          { label: '栽培填 0，野生填 1', example: 0, ...count, max: 1 },
          { label: '树干当前花蜜，kg', example: 0, max: 20 },
        ],
        ([a, b, c, d, e, wild, stored]) => {
          const light = [a, b, c, d, e];
          const possible = light.reduce((n, lx) => n + (lx < 300 ? 0 : Math.min(lx, 10000) / 10000), 0);
          const rate = possible * (wild ? 4 : 16);
          const total = '合计 ' + round(possible) + ' 个满照枝位。持续正常、及时收货时，潜力约 ' + round(rate) + ' kg/周期。';
          const ready = stored >= 20 ? '树干已满，先查采收与出液。' :
            rate > 0 ? '若没有取食、采收和停长，距树干存满还需约 ' + round((20 - stored) * 600 / rate) + ' 秒。' :
            '先等有效枝位恢复，再排收货。';
          return total + ready +
            (light.some(lx => lx > 0 && lx < 300) ? '低于 300 lx 按不能持续健康生长处理，复查萎蔫状态。' : '') +
            (wild ? '野生按四分之一速度。' : '另为每株栽培树预留 100 kg 雪/周期。');
        },
      );
    case 'book_nectar_freezer':
      return model(
        '海豹的蔗糖需求与饲料缓冲',
        [
          { label: '按 100% 代谢折算的成体只数', example: 8, ...positive },
          { label: '可送去冻结的花蜜 kg/周期', example: 320 },
          { label: '其他来源能送达的蔗糖 kg/周期', example: 0 },
          { label: '已可取食的蔗糖库存 kg', example: 4000 },
        ],
        ([seals, nectar, other, stored]) => {
          const need = 30.8 * seals, supply = 0.77 * nectar + other, gap = need - supply;
          return [
            '每周期需蔗糖 ' + round(need) + ' kg，扣除其他来源后至少需处理花蜜 ' +
              round(Math.max(0, need - other) / 0.77) + ' kg。',
            '给定花蜜全转化，约得蔗糖 ' + round(nectar * 0.77) + ' kg、冰 ' + round(nectar * 0.23) + ' kg。' +
              (gap > 1e-7 ? '计入外援仍缺 ' + round(gap) + ' kg 糖，现有库存约能补 ' + round(stored / gap) + ' 周期。' :
                gap < -1e-7 ? '计入外援每周期多 ' + round(-gap) + ' kg 糖。' : '加上其他来源刚够。'),
            '所有来料都停时约撑 ' + round(stored / need) + ' 周期。树上取食的部分需先扣除，仓储与堵在轨道上的糖不自动计入。',
          ].join('\n');
        },
      );
    case 'book_buffer_loop':
      return model(
        '一批偏冷的液体会把库温拉低多少',
        [
          { label: '库内同种液体存量 kg', example: 1000, ...positive },
          { label: '初始库温 °C', example: 30, ...temperature },
          { label: '连续偏冷的入库量 kg', example: 100 },
          { label: '实际入库温度 °C', example: 16, ...temperature },
          { label: '希望守住的最低库温 °C', example: 27, ...temperature },
        ],
        ([stored, start, incoming, cold, floor]) => {
          if (cold > start) return invalid('本例只估偏冷来液。入库温度不能高于初始库温。');
          const batch = (stored * start + incoming * cold) / (stored + incoming);
          const mixed = cold + (start - cold) * Math.exp(-incoming / stored);
          let advice;
          if (start < floor) advice = '初始库温已低于下限。先稳定供温。';
          else if (incoming === 0) advice = '没有冷液进入。';
          else if (cold >= floor) advice = '入液温度已不低于下限。';
          else if (start === floor) advice = '初始库温恰在下限，任何有限存量都无法守住。';
          else {
            const needed = incoming / Math.log1p((start - floor) / (floor - cold));
            advice = '按等流混合，守住下限的理论初始存量至少约 ' + round(needed) + ' kg。' +
              (mixed < floor - 1e-8 ? '预计越过下限，减少连续供冷或提高入液温度。' : '本次估值未越过下限。');
          }
          return '只进不出混匀后约 ' + round(batch) + '°C，等流进出连续混合后约 ' + round(mixed) + '°C。' +
            advice + '只算同种液体的理想混合。另核库容、逐包延迟、环境换热和作物实测最低温。';
        },
      );
    case 'book_cryo_chamber':
      return model(
        '低温产品离相变点还有多远',
        [
          { label: '产品编号，液氧填 1，液氢填 2', example: 2, min: 1, max: 2, ...count },
          { label: '实测最低产品温度 °C', example: -255.4, ...temperature },
          { label: '实测最高产品温度 °C', example: -253.8, ...temperature },
          { label: '每端希望留出的温差 °C', example: 2 },
        ],
        ([kind, min, max, margin]) => {
          if (min > max) return invalid('最低温不能高于最高温。请只填同一种产品的温度。');
          const [low, high] = kind === 1 ? [-218.79, -182.96] : [-259.15, -252.15];
          const cold = min - low, hot = high - max;
          const status = (n) => n < -1e-7 ? '越过标称值 ' + round(-n) + '°C' : '余 ' + round(Math.max(0, n)) + '°C';
          const result = 2 * margin >= high - low - 1e-7 ? '两端裕量用尽了整个液相区间，需重选裕量或方案。' :
            Math.min(cold, hot) < margin - 1e-7 ? '未达到期望裕量，先查' + (cold < hot ? '最冷的换热端。' : '最暖的装载和回流段。') :
              '样本在所选裕量内。';
          return (kind === 1 ? '液氧' : '液氢') + '低温端' + status(cold) + '，高温端' + status(hot) + '。' +
            result + '不要填冷媒温度。相变滞后、停泵和满舱峰值另查。';
        },
      );
    case 'book_legacy_colony':
      return model(
        '旧管里有多少水、能撑多久',
        [
          { label: '管内清水实测总量 kg', example: 200 },
          { label: '其中确认能送到用水端的比例 %', example: 50, ...percent },
          { label: '用户合计取水 kg/s', example: 5, ...positive },
          { label: '已验证能持续补入 kg/s', example: 0 },
          { label: '管存水质量加权温度 °C', example: 78.984, ...temperature },
          { label: '若原地冷却到 °C', example: 40, ...temperature },
        ],
        ([mass, usable, demand, feed, input, target]) => {
          const reserve = mass * usable / 100;
          const deficit = demand - feed;
          const energy = 4.179 * mass * (input - target);
          const budget = deficit > 0
            ? '净缺 ' + round(deficit) + ' kg/s，按恒定负荷约能补 ' + round(reserve / deficit) + ' 秒。'
            : '平均补给不低于取水。另查断流时长和各支路能否收水。';
          return '可用管存 ' + round(reserve) + ' kg。' + budget +
            '若全部原有清水在同处到达目标温度，约' + (energy >= 0 ? '放热 ' : '吸热 ') + round(Math.abs(energy)) +
            ' kDTU。供水和原地换热是分开的情景，均不计相变、机器余量及新水的显热。';
        },
      );
    case 'book_oil_balance':
      return model(
        '同一段时间里，石油锅实际产出多少',
        [
          { label: '两个暂停点之间的模拟秒数', example: 580.542, ...positive },
          { label: '实际排入槽中的原油 kg', example: 4820 },
          { label: '期初槽内原油 kg', example: 1114.27 },
          { label: '期末槽内原油 kg', example: 1219.27 },
          { label: '期间石油泵实际送入管道 kg', example: 6878.18 },
          { label: '期初槽内含泵内石油 kg', example: 198701.12 },
          { label: '期末槽内含泵内石油 kg', example: 196557.96 },
        ],
        ([seconds, oil, oilStart, oilEnd, out, start, end]) => {
          const used = oil + oilStart - oilEnd;
          const produced = out + end - start;
          const residual = produced - used;
          const change = end - start;
          return [
            '泵送 ' + round(out / seconds) + ' kg/s，计入泵内后石油库存' +
              (change < 0 ? '减少 ' : '增加 ') + round(Math.abs(change)) + ' kg。',
            '原油侧消失 ' + round(used) + ' kg，约 ' + round(used / seconds) + ' kg/s。石油侧净产 ' +
              round(produced) + ' kg，约 ' + round(produced / seconds) + ' kg/s。',
            '石油侧减原油侧 ' + round(residual) + ' kg。' + (Math.min(used, produced) < -1e-7
              ? '有负值，检查漏计的进出口、存量和其他相变，不能当作稳定产率。'
              : '仅在无其他进出、无旁路相变时用于估产。核对采样时差、在途量和下一个供料周期。'),
          ].join('\n');
        },
      );
    case 'book_liquid_guard':
      return model(
        '触发停机后会再进来多少',
        [
          { label: '截断点最大流量 kg/s', example: 10 },
          { label: '首次触发到最后过阀的秒数', example: 3 },
          { label: '触发时阀后会入槽的液量 kg', example: 80 },
          { label: '其他未计量及预留 kg', example: 20 },
          { label: '触发时可用净空折算 kg', example: 100 },
        ],
        ([flow, delay, inside, spare, room]) => {
          const tail = flow * delay;
          const required = tail + inside + spare;
          const margin = room - required;
          return [
            '等待截断期间最多再过阀 ' + round(tail) + ' kg，加阀后库存与预留，共需 ' + round(required) + ' kg。',
            margin < -1e-8 ? '净空还缺 ' + round(-margin) + ' kg。提前停料或另设接收槽。'
              : margin > 1e-8 ? '扣除预留后还剩 ' + round(margin) + ' kg。' : '刚好用完净空，没有额外余量。',
            '仅估流入。不扣未确认的外流，若用末端实测总流入就不再加阀后库存。热管还要查停料后的相变。',
          ].join('\n');
        },
      );
    case 'book_crop_reserve':
      return model(
        '检修期间要给田留多少液体',
        [
          { label: '需保供的驯化植株数', example: 4, ...stock },
          { label: '每株满耗 kg/周期', example: 15, ...positive },
          { label: '断供和响应余量共几个周期', example: 3, ...positive },
          { label: '储库实际容量 kg', example: 5000, ...positive },
          { label: '其中确认能交付的存量 kg', example: 300 },
          { label: '恢复后入口实收 kg/周期', example: 120 },
        ],
        ([plants, each, days, capacity, available, incoming]) => {
          if (available > capacity) return invalid('能交付的库存不得超过储库容量。');
          const demand = plants * each;
          const needed = demand * days;
          const low = Math.floor(needed / capacity * 100 + 1e-9) + 1;
          const net = incoming - demand;
          const status = needed > capacity ? '储库全满也不够。'
            : low >= 100 ? '没有足够的整百分比空间设置独立高低位。'
              : '低位可从 ' + low + '% 起算，高位要另留间隔。';
          return [
            '满耗 ' + round(demand) + ' kg/周期，完全断供需要 ' + round(needed) + ' kg。' + status,
            '当前库存约够 ' + round(available / demand) + ' 周期。' +
              (available < needed ? '还缺 ' + round(needed - available) + ' kg。' : '已覆盖指定时长。'),
            net > 0 ? '恢复后每周期净补 ' + round(net) + ' kg，补回整次用量约需 ' + round(needed / net) + ' 周期。'
              : '恢复后的入口仍无余量补库。' + (net < 0 ? '每周期还缺 ' + round(-net) + ' kg。' : ''),
            '只计同一种可送达的灌溉液。按持续生长算，种子、温度和动物实际进食另查。',
          ].join('\n');
        },
      );
    case 'book_irrigation_heat':
      return model(
        '一批灌溉水带来多少热',
        [
          { label: '观察窗内实际输送的清水 kg', example: 360 },
          { label: '完整观察窗的模拟秒数', example: 600, ...positive },
          { label: '窗内有水通过的秒数', example: 36 },
          { label: '入口质量加权平均 °C', example: 88, ...temperature },
          { label: '出口质量加权平均 °C', example: 57, ...temperature },
        ],
        ([mass, time, flowing, input, output]) => {
          if (flowing > time || (mass > 0) !== (flowing > 0)) return invalid('核对过水时长和质量，两者应同时为零或同时为正，过水时间不能超过观察窗。');
          if (mass === 0) return '没有送水。检查管内存水和上次热包的余热。';
          const rate = mass / flowing;
          const energy = 4.179 * mass * (input - output);
          return [
            '全窗平均 ' + round(mass / time) + ' kg/s，过水期间平均 ' + round(rate) + ' kg/s。' +
              (rate > 10 + 1e-7 ? '超过普通单管上限，请核对并联路数与时间窗。' : ''),
            '水' + (energy >= 0 ? '放热' : '吸热') + '约 ' + round(Math.abs(energy)) + ' kDTU，全窗平均约 ' +
              round(Math.abs(energy / time)) + ' kDTU/s，过水期间折算约 ' + round(Math.abs(energy / flowing)) + ' kDTU/s。',
            '只适用于未相变的同一批清水。扣除管段存量和分支分流后再对账。不能把全程放热都算给一间房。',
          ].join('\n');
        },
      );
    case 'book_temperature':
      return model(
        '温差与换热量',
        [
          { label: '流量 kg/s', example: 10 },
          { label: '比热 DTU/g/°C', example: 4.179, ...positive },
          { label: '温差 °C', example: 14 },
        ],
        ([f, c, t]) => '显热流约 ' + round(f * c * t) + ' kDTU/s。只适用于不发生相变的区间。',
      );
    default:
      return undefined;
  }
}
