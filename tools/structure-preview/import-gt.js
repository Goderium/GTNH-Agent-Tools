const gtImport = (() => {
  const MAX_SOURCE = 16000000,
    MAX_CELLS = 2000000,
    MAX_TOKENS = 4000000;
  const axes = { north: [-1, 0, 0, 1], south: [1, 0, 0, -1], west: [0, 1, 1, 0], east: [0, -1, -1, 0] };
  const ringIds = new Set([1, 2, 3, 5, 18, 20, 21, 22, 24, 31, 43, 52]);
  const ids = new Set([
    ...ringIds,
    0,
    12,
    13,
    14,
    16,
    19,
    23,
    25,
    27,
    28,
    29,
    30,
    ...Array.from({ length: 16 }, (_, i) => i + 32),
    49,
    50,
    51,
    53,
    55,
    56,
    57,
    58,
    59,
    60,
    61,
  ]);
  const labels = {
    44: "通用仓位",
    45: "未曾存在之星主机",
    46: "无人机输入总线",
    47: "无人机输出总线",
    49: "无人机流体输入",
    59: "底部能源仓",
  };
  // Representative material names mirror structure_materials.py; these are not block IDs.
  const starNames = {
    0: "gtnhcommunitymod:MetaBlockCasing01/9",
    1: "thaumcraft:pedestal_top",
    2: "gtnhcommunitymod:MetaBlockCasing02/5",
    3: "gtnhcommunitymod:MetaBlockCasing02/9",
    5: "gtnhcommunitymod:MetaBlockCasing02/0",
    12: "bartworks:InfinityReinforcedBoronSilicateGlassBlock",
    13: "bartworks:InfinityReinforcedBoronSilicateGlassBlock",
    14: "chisel:arcane/moonGlowAnim",
    16: "gtnhcommunitymod:CondensedStarCore/0",
    18: "gregtech:iconsets/MACHINE_CASING_RADIANT_NAQUADAH_ALLOY",
    19: "chisel:arcane/bigBrick",
    20: "chisel:arcane/runes-r16",
    21: "chisel:arcane/ArcaneBorder",
    22: "chisel:arcane/runesGlow-r16",
    23: "dreamcraft:blockBloodyIchorium",
    24: "extrautils:greenscreen",
    25: "chisel:arcane/moonEngrave",
    27: "alchemicalwizardry:LargeBloodStoneBrick",
    28: "alchemicalwizardry:FireRitualStone",
    29: "gtnhcommunitymod:MetaBlockCasing02/0",
    30: "alchemicalwizardry:DuskRitualStone",
    31: "thaumcraft:amberblock",
    32: "gregtech:materialicons/NONE/frameGt",
    33: "gtnhcommunitymod:MetaBlockGlow01/0_base",
    34: "thaumicbases:crystal/air",
    35: "thaumicbases:crystal/fire",
    36: "thaumicbases:crystal/water",
    37: "thaumicbases:crystal/earth",
    38: "thaumicbases:crystal/order",
    39: "thaumicbases:crystal/entropy",
    40: "thaumicbases:crystal/tainted",
    41: "thaumcraft:obsidiantile",
    42: "thaumcraft:es_1",
    43: "gtnhcommunitymod:MetaBlockCasing02/1",
    50: "thaumcraft:warded_glass_1",
    51: "dreamcraft:blockBloodyThaumium",
    52: "dreamcraft:blockBloodyVoid",
    53: "goodgenerator:MagicCasing",
    55: "bloodarsenal:blood_infused_diamond_block",
    56: "thaumicbases:dust_block",
    57: "thaumicbases:thauminiteblock",
    58: "gregtech:iconsets/MACHINE_CASING_MINING_BLACKPLUTONIUM",
    60: "gregtech:materialicons/NONE/frameGt",
    61: "alchemicalwizardry:AirRitualStone",
  };
  function fail(message) {
    throw new Error(message);
  }
  function frontOf(opts) {
    const f = opts.front || "north";
    if (!Object.hasOwn(axes, f)) fail("正面须为 north、east、south 或 west");
    return f;
  }
  function world(a, b, c, f) {
    const [ax, az, cx, cz] = axes[f];
    return [a * ax + c * cx, -b, a * az + c * cz].map((v) => v || 0);
  }
  function tokenize(source) {
    if (typeof source !== "string" || source.length > MAX_SOURCE) fail("文本不是字符串或超过 1600 万字符");
    const out = [],
      re =
        /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*'|[A-Za-z_$][\w$]*|[^\s]/gy;
    let p = 0;
    while (p < source.length) {
      re.lastIndex = p;
      const m = re.exec(source);
      if (!m) fail("Java 文本包含未结束的字符串或注释");
      const t = m[0];
      p = re.lastIndex;
      if (!/^\s|^\/\//.test(t) && !t.startsWith("/*")) {
        out.push(t);
        if (out.length > MAX_TOKENS) fail("Java 文本标记过多");
      }
    }
    return out;
  }
  function declarations(t) {
    const result = [];
    for (let i = 0; i + 6 < t.length; i++)
      if (
        t[i] === "String" &&
        t[i + 1] === "[" &&
        t[i + 2] === "]" &&
        t[i + 3] === "[" &&
        t[i + 4] === "]" &&
        /^[A-Za-z_$][\w$]*$/.test(t[i + 5]) &&
        t[i + 6] === "="
      )
        result.push({ name: t[i + 5], at: i + 7 });
    return result;
  }
  function arrays(source) {
    return [...new Set(declarations(tokenize(source)).map((x) => x.name))];
  }
  function javaString(t) {
    if (!t || t[0] !== '"' || t[t.length - 1] !== '"') fail("每行必须是静态 Java 字符串字面量");
    let s = "";
    for (let i = 1; i < t.length - 1; i++) {
      let c = t[i];
      if (c === "\\") {
        c = t[++i];
        const escapes = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "'": "'", "\\": "\\" };
        if (Object.hasOwn(escapes, c)) c = escapes[c];
        else if (c === "u") {
          while (t[i + 1] === "u") i++;
          const h = t.slice(i + 1, i + 5);
          if (!/^[\da-f]{4}$/i.test(h)) fail("Java Unicode 转义无效");
          c = String.fromCharCode(parseInt(h, 16));
          i += 4;
        } else if (/[0-7]/.test(c || "")) {
          let n = c;
          const max = c <= "3" ? 3 : 2;
          while (n.length < max && /[0-7]/.test(t[i + 1] || "")) n += t[++i];
          c = String.fromCharCode(parseInt(n, 8));
        } else fail("不支持的 Java 字符串转义");
      }
      if (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || /[\uD800-\uDFFF]/.test(c))
        fail("结构字符须为可打印的单个 Java 字符");
      s += c;
    }
    return s;
  }
  function parseShape(t, start) {
    let i = start,
      transposed = false;
    if (t[i] === "StructureUtility" && t[i + 1] === ".") i += 2;
    if (t[i] === "transpose" && t[i + 1] === "(") {
      transposed = true;
      i += 2;
    }
    if (t[i] === "new" && t.slice(i + 1, i + 6).join(" ") === "String [ ] [ ]") i += 6;
    function array(read) {
      if (t[i] === "new" && t.slice(i + 1, i + 4).join(" ") === "String [ ]") i += 4;
      if (t[i++] !== "{") fail("需要静态 String[][] 初始化式，不能执行 Java 表达式");
      const a = [];
      while (t[i] !== "}") {
        if (i >= t.length) fail("结构数组未闭合");
        a.push(read());
        if (a.length > MAX_CELLS) fail("结构数组过大");
        if (t[i] === ",") i++;
        else if (t[i] !== "}") fail("数组需要逗号或结束括号，不能执行表达式");
      }
      i++;
      return a;
    }
    const shape = array(() => array(() => javaString(t[i++])));
    if (transposed && t[i++] !== ")") fail("transpose 未闭合");
    if (!shape.length || shape.some((layer) => !layer.length)) fail("结构必须包含非空层和行");
    return { shape, end: i, transposed };
  }
  function color(index) {
    const hue = (index * 137.508) % 360,
      c = 0.54,
      x = c * (1 - Math.abs(((hue / 60) % 2) - 1)),
      m = 0.32;
    const rgb =
      hue < 60
        ? [c, x, 0]
        : hue < 120
          ? [x, c, 0]
          : hue < 180
            ? [0, c, x]
            : hue < 240
              ? [0, x, c]
              : hue < 300
                ? [x, 0, c]
                : [c, 0, x];
    return (
      "#" +
      rgb
        .map((v) =>
          Math.round((v + m) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  }
  function scene(name, front, notes) {
    return { name: name || "导入结构", front, parts: [], materials: {}, boxes: [], importNotes: notes };
  }
  function material(model, key, label, palette) {
    if (Object.hasOwn(model.materials, key)) return;
    if (Object.keys(model.materials).length >= 2047) fail("材料种类超过 2,047");
    const custom = palette && palette[key];
    model.materials[key] = {
      name: label,
      color: color(Object.keys(model.materials).length),
      ...(key === "-" ? { air: true } : {}),
      ...(custom && typeof custom === "object" ? custom : {}),
    };
  }
  function put(model, xyz, key, part, tier) {
    if (xyz.some((x) => !Number.isInteger(x) || x < -32768 || x > 32767)) fail("结构坐标超出 16 位范围");
    if (model.boxes.length >= MAX_CELLS) fail("结构超过 200 万格");
    model.boxes.push([...xyz, 1, 1, 1, key, part, tier]);
  }
  function text(source, name, opts = {}) {
    const t = tokenize(source),
      decl = declarations(t);
    let start = 0,
      selected = null;
    if (decl.length) {
      if (!opts.array && decl.length !== 1) {
        const arrays = [...new Set(decl.map((d) => d.name))];
        if (arrays.length === 1) fail("同名 String[][] 数组不唯一，请粘贴其中一段");
        const e = Error(
          "存在多个 String[][] 数组，请选择其中一个" +
            (opts.cli ? "，用 --array 指定 " + arrays.slice(0, 30).join("、") : ""),
        );
        e.arrays = arrays;
        throw e;
      }
      const choices = decl.filter((d) => d.name === (opts.array || decl[0].name));
      if (choices.length !== 1) fail("找不到唯一的数组 " + opts.array);
      selected = choices[0].name;
      start = choices[0].at;
    } else if (opts.array) fail("独立初始化式没有数组名称");
    else if (
      t[0] !== "{" &&
      t[0] !== "new" &&
      t[0] !== "transpose" &&
      !(t[0] === "StructureUtility" && t[1] === ".")
    ) {
      const candidates = [];
      for (let i = 0; i + 7 < t.length; i++)
        if (t[i] === "new" && t.slice(i + 1, i + 7).join(" ") === "String [ ] [ ] {") {
          let begin = i;
          if (t[i - 1] === "(" && t[i - 2] === "transpose") begin = i - 2;
          if (t[begin - 1] === "." && t[begin - 2] === "StructureUtility") begin -= 2;
          candidates.push(begin);
        }
      if (candidates.length !== 1) fail("找不到唯一的内联 String[][] 初始化式");
      start = candidates[0];
    }
    const parsed = parseShape(t, start),
      shape = parsed.shape;
    if (t[parsed.end] && ![";", ")"].includes(t[parsed.end])) fail("数组后存在不支持的表达式");
    const notes = [];
    let order = opts.order;
    if (!order && parsed.transposed) order = "bc";
    if (
      !order &&
      !selected &&
      start > 0 &&
      /\baddShape \( [^,]+ , $/.test(t.slice(Math.max(0, start - 8), start).join(" ") + " ")
    )
      order = "cb";
    if (!order && selected) {
      const joined = t.join(" "),
        escaped = selected.replace(/[$]/g, "\\$&");
      const bc = new RegExp("(?:transpose) \\( " + escaped + " \\)").test(joined);
      const cb = new RegExp("addShape \\( [^,]+ , " + escaped + " \\)").test(joined);
      if (bc !== cb) order = bc ? "bc" : "cb";
    }
    if (!order) {
      order = "bc";
      notes.push("未识别数组次序，按 transpose 的 [B][C] 解释。直接 addShape 请选 cb。");
    }
    if (!["bc", "cb"].includes(order)) fail("数组次序须为 bc 或 cb");
    if (order === "bc" && shape.some((l) => l.length !== shape[0].length))
      fail("transpose 的各层行数必须相同");
    const found = [];
    let total = 0;
    shape.forEach((layer, o) =>
      layer.forEach((row, n) => {
        total += row.length;
        if (total > MAX_CELLS) fail("结构超过 200 万字符格");
        const b = order === "bc" ? o : n,
          c = order === "bc" ? n : o;
        for (let a = 0; a < row.length; a++) if (row[a] === "~") found.push([a, b, c]);
      }),
    );
    if (found.length > 1) fail("存在多个 ~ 主机，请选择单个结构片");
    let offset = opts.offset;
    if (offset === undefined || offset === null) {
      if (found.length) offset = found[0];
      else {
        offset = [0, 0, 0];
        notes.push("未提供 offset 且没有 ~ 主机，使用 [0,0,0]，坐标原点可能需要调整。");
      }
    }
    if (!Array.isArray(offset) || offset.length !== 3 || offset.some((v) => !Number.isSafeInteger(v)))
      fail("offset 必须是三个整数 [A,B,C]");
    if (found.length && found[0].some((v, i) => v !== offset[i])) fail("offset 与 ~ 主机位置不一致");
    const f = frontOf(opts),
      out = scene(name, f, notes);
    out.parts.push({ id: "main", name: selected || "主体" });
    shape.forEach((layer, o) =>
      layer.forEach((row, n) => {
        const b = order === "bc" ? o : n,
          c = order === "bc" ? n : o;
        for (let a = 0; a < row.length; a++) {
          const sym = row[a];
          if (sym === " ") continue;
          material(
            out,
            sym,
            { "~": "控制器", "-": "所需空气", "+": "任意非空气方块" }[sym] || sym,
            opts.palette,
          );
          put(out, world(a - offset[0], b - offset[1], c - offset[2], f), sym, 0, 1);
        }
      }),
    );
    if (!out.boxes.length) fail("结构没有实体或所需空气");
    out.importInfo = { format: "StructureLib", array: selected, order, offset };
    if (found.length) out.controller = [0, 0, 0];
    return out;
  }
  function symbol(m) {
    return m === 44 ? "@" : m === 45 ? "~" : String.fromCharCode((m >= 60 ? 128 : 65) + m);
  }
  function section(x, y, z) {
    const r = Math.max(Math.abs(x), Math.abs(z), (Math.abs(x) + Math.abs(z)) / Math.sqrt(2));
    return y > 11 && (r > 22 || y >= 30)
      ? 7
      : r >= 88
        ? 6
        : x * x + z * z <= 784
          ? 1
          : Math.abs(z) >= Math.abs(x)
            ? z < 0
              ? 2
              : 4
            : x > 0
              ? 3
              : 5;
  }
  function reader(bytes, magic) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > 16000000 || bytes.byteLength < 8)
      fail(magic + " 数据无效或超过 1600 万字节");
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = 0;
    function read(n, fn) {
      if (p + n > v.byteLength) fail(magic + " 记录不完整");
      const x = v[fn](p, false);
      p += n;
      return x;
    }
    const r = {
      u32: () => read(4, "getUint32"),
      i32: () => read(4, "getInt32"),
      i16: () => read(2, "getInt16"),
      u8: () => read(1, "getUint8"),
      done: () => {
        if (p !== v.byteLength) fail(magic + " 存在多余数据");
      },
    };
    if (r.u32() !== (magic === "STAR" ? 0x53544152 : 0x53545247)) fail("错误的 " + magic + " 签名");
    return r;
  }
  function binary(main, rings, name, opts = {}) {
    if (!main && !rings) fail("请选择 STAR 主体或 STRG 星环");
    const f = frontOf(opts),
      notes = [],
      map = new Map(),
      rs = new Map(),
      key = (x, y, z) => `${x},${y},${z}`;
    if (rings) {
      const r = reader(rings, "STRG");
      if (r.u32() !== 1) fail("不支持的 STRG 版本");
      for (let ring = 1; ring <= 3; ring++) {
        const count = r.i32();
        if (count < 1 || count > 16384) fail("STRG 星环尺寸超限");
        for (let i = 0; i < count; i++) {
          const x = r.i16(),
            y = r.i16(),
            z = r.i16(),
            m = r.u8(),
            k = key(x, y, z);
          if (rs.has(k) || !ringIds.has(m) || Math.max(Math.abs(x), Math.abs(z)) > 84 || y < 16 || y > 184)
            fail("STRG 星环坐标或材料无效 " + k);
          rs.set(k, { x, y, z, m, ring });
        }
      }
      r.done();
    }
    if (main) {
      const r = reader(main, "STAR"),
        n = r.u32();
      if (n < 1 || n > 256) fail("STAR 分区数超限");
      for (let p = 0; p < n; p++) {
        const bounds = Array.from({ length: 6 }, () => r.i16()),
          count = r.i32();
        const sizes = [0, 1, 2].map((i) => bounds[i + 3] - bounds[i] + 1);
        if (
          sizes.some((x) => x < 1) ||
          sizes.reduce((a, b) => a * b, 1) > MAX_CELLS ||
          count < 1 ||
          count > 4096
        )
          fail("STAR 分区尺寸超限");
        for (let i = 0; i < count; i++) {
          const x = r.i16(),
            y = r.i16(),
            z = r.i16(),
            m = r.u8(),
            k = key(x, y, z);
          if (map.has(k) || !ids.has(m & 127) || [x, y, z].some((q, j) => q < bounds[j] || q > bounds[j + 3]))
            fail("STAR 格位或材料无效 " + k);
          map.set(k, { x, y, z, m });
        }
      }
      r.done();
      let controllers = 0;
      for (const c of map.values())
        if ((c.m & 127) === 45) {
          controllers++;
          if (c.x !== 0 || c.y !== 8 || c.z !== 6) fail("STAR 主机位置无效");
        }
      if (controllers !== 1) fail("STAR 必须包含一个主机 (0,8,6)");
      for (const [k, c] of rs)
        if (!map.has(k) || (map.get(k).m & 127) !== c.m) fail("STAR 与 STRG 星环格位或材料不一致 " + k);
      if (!rings) notes.push("未提供 STRG，无法识别星环归属。已读入完整主体并按空间分区显示。");
    } else {
      for (const [k, c] of rs) map.set(k, c);
      notes.push("仅导入 STRG 星环，不含主体及主机，星环等级按主体显示。");
    }
    const out = scene(name, f, notes),
      parts = new Map();
    out.tiers = ["主体", "含无人机"];
    for (const [k, c] of map) {
      const ring = rs.get(k)?.ring || 0,
        drone = !!(c.m & 128),
        sect = ring ? "星环 " + ring : "分区 " + section(c.x, c.y, c.z),
        id = (drone ? "drone" : "main") + "-" + (ring ? "ring-" + ring : "section-" + section(c.x, c.y, c.z));
      let part = parts.get(id);
      if (part === undefined) {
        part = out.parts.length;
        parts.set(id, part);
        out.parts.push({ id, name: (drone ? "无人机 · " : "主体 · ") + sect });
      }
      const m = c.m & 127,
        sym = symbol(m);
      material(out, sym, labels[m] || starNames[m] || "STAR 材料 " + m, opts.palette);
      put(out, world(c.x, 8 - c.y, 6 - c.z, f), sym, part, drone ? 2 : 1);
    }
    if (main) out.controller = [0, 0, 0];
    return out;
  }
  return { arrays, text, binary };
})();
