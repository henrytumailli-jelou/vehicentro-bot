// Cliente del BDC de Vehicentro: OAuth client credentials, clasificación de respuestas
// y registro del lead. Sin dependencias del runtime de Functions para poder probarlo solo.

export type Tipo = "ok" | "vacio" | "negocio" | "indisponible" | "incierto";
// Alias y no interface: el SDK exige un objeto con firma de índice como respuesta.
export type Resultado<T = unknown> = {
  ok: boolean;
  tipo: Tipo;
  data: T | null;
  mensaje?: string;
};

export interface Config {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  idConexion: string;
  // Producción (D-32): el id_conexion es el `codigo` de botwa_marcas de cada marca.
  conexionPorMarca?: boolean;
  enviarAsesor?: boolean;
  // Consulta de buró (sección 6): solo con buro.habilitado; sin auth si el cliente no la define.
  buro?: { habilitado: boolean; url: string; authHeader?: string; authValue?: string; timeoutMs?: number };
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

// deno-lint-ignore no-explicit-any
const res = (tipo: Tipo, data: any = null, mensaje?: string): Resultado<any> => ({
  ok: tipo === "ok" || tipo === "vacio",
  tipo,
  data,
  ...(mensaje ? { mensaje } : {}),
});

// Token compartido por la instancia; vence a los 55 min aunque el BDC diga 60.
let cache: { token: string; vence: number } | null = null;
export const _resetToken = () => {
  cache = null;
  catalogoCache = null;
};

// Catálogo de todas las marcas para la búsqueda; 10 min por instancia.
// deno-lint-ignore no-explicit-any
let catalogoCache: { data: any[]; vence: number } | null = null;

export function normalizarCelular(valor: string | null | undefined): string | null {
  const d = String(valor ?? "").replace(/\D/g, "");
  if (/^09\d{8}$/.test(d)) return d;
  if (/^5939\d{8}$/.test(d)) return "0" + d.slice(3);
  if (/^9\d{8}$/.test(d)) return "0" + d;
  return null;
}

export const enmascarar = (v: string | null | undefined) =>
  v ? String(v).slice(0, 2) + "****" + String(v).slice(-2) : "";

const sinAcentos = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export class Bdc {
  constructor(private cfg: Config) {}

  private get f() {
    return this.cfg.fetch ?? fetch;
  }

  private async llamar(url: string, init: RequestInit, timeoutMs?: number): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs ?? this.cfg.timeoutMs ?? 10_000);
    try {
      return await this.f(url, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(t);
    }
  }

  async token(forzar = false): Promise<string | null> {
    if (!forzar && cache && cache.vence > Date.now()) return cache.token;
    const basic = btoa(`${this.cfg.clientId}:${this.cfg.clientSecret}`);
    try {
      const r = await this.llamar(`${this.cfg.baseUrl}/oauth/token`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      });
      if (!r.ok) {
        this.cfg.log?.("bdc_token_rechazado", { status: r.status });
        return null;
      }
      const j = await r.json();
      const segs = Number(j.expires_in ?? 3600);
      cache = { token: j.access_token, vence: Date.now() + Math.min(segs - 300, 3300) * 1000 };
      this.cfg.log?.("bdc_token_ok", { expira_en: segs });
      return cache.token;
    } catch (e) {
      this.cfg.log?.("bdc_token_error", { error: String(e) });
      return null;
    }
  }

  // Lectura: 1 reintento ante red/5xx; 401 → token nuevo y 1 repetición.
  async get<T = unknown>(ruta: string): Promise<Resultado<T[]>> {
    for (let intento = 0; intento < 2; intento++) {
      const tok = await this.token();
      if (!tok) return res("indisponible", null, "sin token");
      let r: Response;
      try {
        r = await this.llamar(`${this.cfg.baseUrl}/api/conexiones/${ruta}`, {
          headers: { Authorization: `Bearer ${tok}` },
        });
      } catch (e) {
        this.cfg.log?.("bdc_get_red", { ruta: ruta.split("/")[0], intento, error: String(e) });
        continue;
      }
      this.cfg.log?.("bdc_get", { ruta: ruta.split("/")[0], status: r.status, intento });
      if (r.status === 401) {
        _resetToken();
        if (intento === 0) continue;
        return res("indisponible", null, "token rechazado");
      }
      if (r.status >= 500) {
        this.cfg.log?.("bdc_get_5xx", { ruta: ruta.split("/")[0], status: r.status, intento });
        continue;
      }
      if (r.status === 404) return res("negocio", null, "ruta inexistente");
      let j: { status?: string; data?: T[]; message?: string };
      try {
        j = await r.json();
      } catch {
        return res("indisponible", null, "respuesta no es JSON");
      }
      if (j.status === "error") return res("negocio", null, j.message ?? "error del BDC");
      const data = Array.isArray(j.data) ? j.data : [];
      this.cfg.log?.("bdc_get_resultado", { ruta: ruta.split("/")[0], n: data.length });
      return data.length ? res("ok", data) : res("vacio", []);
    }
    return res("indisponible", null, "sin respuesta");
  }

  marcas() {
    return this.get<{ id: number; nombre: string; codigo?: string; objeciones?: string }>("botwa_marcas");
  }

  // Objeciones frecuentes de la marca y su respuesta sugerida (campo objeciones de 4.1, doc del 07/12). Es una guía
  // para el agente, no se envía completa al cliente: con consulta devuelve solo las más parecidas.
  async objeciones(idMarca: number, consulta?: string) {
    const ms = await this.marcas();
    if (ms.tipo !== "ok") return { ...ms, data: null };
    const m = ms.data!.find((x) => Number(x.id) === Number(idMarca));
    if (!m) return res("negocio", null, "marca no encontrada");
    const todas = parsearObjeciones(String(m.objeciones ?? ""));
    if (!todas.length) return res("vacio", { marca: m.nombre, total: 0, objeciones: [] });
    const elegidas = consulta ? objecionesParecidas(todas, consulta) : todas.slice(0, 8);
    return res("ok", { marca: m.nombre, total: todas.length, objeciones: elegidas });
  }

  // id_conexion del POST del lead. Con conexionPorMarca y sin código de la marca no se
  // registra en otra conexión: sale como negocio o indisponible (fail-closed).
  async conexion(idMarca: number): Promise<Resultado<string>> {
    if (!this.cfg.conexionPorMarca) return res("ok", this.cfg.idConexion);
    const ms = await this.marcas();
    if (ms.tipo !== "ok") return { ...ms, data: null } as Resultado<string>;
    const codigo = String(ms.data!.find((m) => Number(m.id) === Number(idMarca))?.codigo ?? "").trim();
    return codigo ? res("ok", codigo) : res("negocio", null, "marca sin id_conexion");
  }

  // maxFicha: el bot recibe la ficha recortada (4000); la sincronización del Shop la pide completa.
  async modelos(idMarca: number, busqueda?: string, maxFicha = 4000) {
    const r = await this.get<Record<string, unknown>>(`botwa_modelos/${idMarca}`);
    if (r.tipo !== "ok") return r;
    const q = busqueda ? sinAcentos(busqueda) : "";
    const items = (r.data ?? [])
      .filter((m) => !q || sinAcentos(String(m.nombre_modelo ?? "")).includes(q))
      .map((m) => ({
        id_modelo: m.id_modelo,
        nombre: m.nombre_modelo,
        segmento: m.nombre_segmento,
        precio: m.precio_venta,
        moneda: m.moneda,
        caracteristicas: m.caracteristicas,
        ficha: parsearFicha(m.json_ficha_tecnica, maxFicha),
        url_ficha: urlFicha(m),
        imagenes: String(m.imagenes ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        videos: String(m.videos ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      }));
    return items.length ? res("ok", items) : res("vacio", []);
  }

  // Catálogo completo (todas las marcas) con índice de búsqueda; 10 min en memoria.
  async catalogo(): Promise<Resultado<ModeloCatalogo[]>> {
    if (catalogoCache && catalogoCache.vence > Date.now()) return res("ok", catalogoCache.data);
    const ms = await this.marcas();
    if (ms.tipo !== "ok") return { ...ms, data: null } as Resultado<ModeloCatalogo[]>;
    const porMarca = await Promise.all(
      (ms.data ?? []).map(async (mk) => ({ mk, r: await this.get<Record<string, unknown>>(`botwa_modelos/${mk.id}`) })),
    );
    if (porMarca.some((x) => x.r.tipo !== "ok" && x.r.tipo !== "vacio")) return res("indisponible", null, "modelos sin respuesta");
    const data: ModeloCatalogo[] = [];
    for (const { mk, r } of porMarca) {
      for (const m of r.data ?? []) {
        const ficha = parsearFicha(m.json_ficha_tecnica, 100_000);
        const tf = textoFicha(ficha);
        const nombre = String(m.nombre_modelo ?? "");
        const segmento = String(m.nombre_segmento ?? "");
        const carac = String(m.caracteristicas ?? "");
        const imgs = String(m.imagenes ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        data.push({
          id_modelo: Number(m.id_modelo),
          sku: `VEH-${m.id_modelo}`,
          nombre,
          marca: mk.nombre,
          id_marca: mk.id,
          segmento,
          precio: Number(m.precio_venta),
          moneda: String(m.moneda ?? "USD"),
          etiquetas: etiquetas(nombre, segmento, carac, tf),
          caracteristicas: carac.slice(0, 300),
          imagen: imgs[0] ?? null,
          url_ficha: urlFicha(m),
          texto: `${sinAcentos(`${nombre} ${mk.nombre} ${segmento} ${carac}`)} | ${tf}`,
        });
      }
    }
    catalogoCache = { data, vence: Date.now() + 10 * 60_000 };
    return data.length ? res("ok", data) : res("vacio", []);
  }

  // Busca en todas las marcas (o en una) por nombre, modelo, segmento o características.
  // Sin términos útiles devuelve todo el catálogo. coincidencia: «exacta» = cada término está
  // en el nombre o en una etiqueta; «relacionada» = alguno solo aparece en la ficha o no aparece.
  async buscar(consulta: string, idMarca?: number) {
    const c = await this.catalogo();
    if (c.tipo !== "ok") return { ...c, data: null };
    const base = (c.data ?? []).filter((m) => !idMarca || m.id_marca === idMarca);
    const terminos = terminosConsulta(consulta ?? "");
    const filas = base
      .map((m) => {
        const ps = terminos.length ? puntosPorTermino(m, terminos) : [3];
        return { m, p: ps.reduce((a, b) => a + b, 0), exacta: ps.every((x) => x >= 3) };
      })
      .filter((x) => x.p > 0)
      .sort((a, b) => Number(b.exacta) - Number(a.exacta) || b.p - a.p || a.m.precio - b.m.precio);
    const resultados = filas.map(({ m, exacta }) => {
      const { texto: _t, ...pub } = m;
      return { ...pub, coincidencia: exacta ? "exacta" : "relacionada" };
    });
    const marcas = [...new Set(resultados.map((r) => r.marca))];
    this.cfg.log?.("bdc_buscar", { terminos: terminos.length, resultados: resultados.length, marcas: marcas.length });
    return resultados.length
      ? res("ok", { terminos, marcas, resultados })
      : res("vacio", { terminos, marcas: [], resultados: [] });
  }

  async agencias(idMarca: number, ciudad?: string) {
    const r = await this.get<Record<string, unknown>>(`botwa_agencias/${idMarca}`);
    if (r.tipo !== "ok") return { ...r, data: null };
    const todas = (r.data ?? []).map((a) => ({
      id: a.id_agencia,
      nombre: a.nombre_agencia,
      ciudad: a.ciudad_agencia,
      provincia: a.provincia_agencia,
      direccion: a.direccion_agencia,
      referencia: a.referencia_agencia,
      ubicacion: a.ubicacion_agencia,
      horario: String(a.horario_agencia ?? "").replace(/\r\n/g, "\n"),
      foto: fotoAgencia(a.foto_agencia),
    }));
    const ciudades = [...new Set(todas.map((a) => String(a.ciudad ?? "")).filter(Boolean))].sort();
    const agencias = ciudad
      ? todas.filter((a) => sinAcentos(String(a.ciudad ?? "")) === sinAcentos(ciudad))
      : todas;
    return agencias.length ? res("ok", { ciudades, agencias }) : res("vacio", { ciudades, agencias: [] });
  }

  async asesorDeAgencia(idAgencia: number, idMarca: number) {
    const r = await this.get<Record<string, unknown>>(`botwa_asesores/${idAgencia}/${idMarca}`);
    return r.tipo === "ok" ? res("ok", await this.conUbicacion(asesor(r.data![0]), idMarca)) : { ...r, data: null };
  }

  // 4.4 y 4.5 no traen el mapa: se toma de la agencia del asesor en 4.3. Si 4.3 falla, el asesor sigue sin link.
  async conUbicacion(a: Asesor, idMarca: number): Promise<Asesor> {
    if (!a.id_agencia) return a;
    try {
      const ag = await this.agencias(idMarca);
      const fila = ag.tipo === "ok" ? ag.data!.agencias.find((x) => Number(x.id) === Number(a.id_agencia)) : undefined;
      const u = String(fila?.ubicacion ?? "").trim();
      return /^https?:\/\//i.test(u) ? { ...a, ubicacion: u } : a;
    } catch {
      return a;
    }
  }

  async existeAsesor(idMarca: number, celular: string | null, cedula?: string | null) {
    const cel = normalizarCelular(celular);
    if (!cel) return res("negocio", null, "celular inválido");
    const ced = cedula && /^\d{10,13}$/.test(cedula) ? cedula : "null";
    const r = await this.get<Record<string, unknown>>(`botwa_existe_asesor/${idMarca}/${ced}/${cel}`);
    return r.tipo === "ok" ? res("ok", await this.conUbicacion(asesor(r.data![0]), idMarca)) : { ...r, data: null };
  }

  // Escritura (D-28): el asesor sale de 4.4 con la agencia elegida, ANTES del registro.
  // En producción (enviarAsesor) el lead lleva id_agencias e id_asesor; en pruebas
  // (TESTCLARO) no, como pide la documentación del cliente. El POST nunca se reintenta
  // salvo un 401 (no llegó a registrarse); con resultado incierto se verifica con 4.5.
  // Doc 18/11: el 201 trae {resultado: OK | LISTAS_NEGRAS, id_prospecto, id_usuario}.
  async lead(l: LeadEntrada): Promise<Resultado<LeadSalida>> {
    const cel = normalizarCelular(l.celular);
    if (!cel) return res("negocio", null, "celular inválido");
    const cx = await this.conexion(l.id_marca);
    if (cx.tipo !== "ok") {
      this.cfg.log?.("bdc_lead_sin_conexion", { id_marca: l.id_marca, tipo: cx.tipo });
      return { ...cx, data: null } as Resultado<LeadSalida>;
    }
    let asesorAgencia: Asesor | null = null;
    if (l.id_agencia != null) {
      const a = await this.asesorDeAgencia(Number(l.id_agencia), l.id_marca);
      asesorAgencia = a.tipo === "ok" ? (a.data as Asesor) : null;
    }
    // Doc 07/12 (sección 6): el buró va antes del lead. Score ≥ 400: flujo normal; < 400: sin agencia ni asesor y el
    // mensaje final no presenta al asesor. Si se consultó y no trae score (error o cédula no reconocida) se trata como
    // score bajo (decisión 21/12). Si no se consultó (apagado, sin cédula o sin modelo) el lead sigue como antes.
    const buro = await this.consultarBuro(l, cel);
    const scoreBajo = buro != null && (buro.score == null || buro.score < 400);
    const conAsesor = !!(this.cfg.enviarAsesor && asesorAgencia && !scoreBajo);
    const body = JSON.stringify({
      nombres: (l.nombres || "Cliente WhatsApp").slice(0, 120),
      celular: cel,
      // D-47: con asesor existente el lead va sin cédula; vacío se manda como null.
      cedula: String(l.cedula ?? "").trim() || null,
      id_modelo: String(l.id_modelo),
      notas: (l.notas ?? "").slice(0, 1000),
      direccion: l.ciudad ?? null,
      ...(conAsesor ? { id_agencias: String(asesorAgencia!.id_agencia), id_asesor: asesorAgencia!.id } : {}),
      ...(buro ? { so_id: buro.so_id, score: buro.score == null ? null : String(buro.score), recommendation: buro.recommendation } : {}),
    });
    let estado: "registrado" | "incierto" | "negocio" | "listas_negras" = "incierto";
    let cuerpo: { resultado?: string; id_prospecto?: string; id_usuario?: string; [k: string]: unknown } = {};
    for (let intento = 0; intento < 2; intento++) {
      const tok = await this.token();
      if (!tok) return res("indisponible", null, "sin token");
      let r: Response;
      try {
        r = await this.llamar(`${this.cfg.baseUrl}/api/conexiones/botwa/${encodeURIComponent(cx.data!)}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body,
        });
      } catch (e) {
        this.cfg.log?.("bdc_lead_red", { celular: enmascarar(cel), error: String(e) });
        estado = "incierto";
        break;
      }
      if (r.status === 401 && intento === 0) {
        _resetToken();
        continue;
      }
      try {
        cuerpo = await r.json();
      } catch {
        cuerpo = {};
      }
      const resultado = String(cuerpo.resultado ?? "").toUpperCase();
      if (r.status === 201 || r.status === 200) {
        // Sin cuerpo legible se confía en el 201; un resultado desconocido se verifica con 4.5.
        estado = resultado === "LISTAS_NEGRAS" ? "listas_negras" : resultado === "OK" || !resultado ? "registrado" : "incierto";
      } else if (r.status === 400 || r.status === 404 || r.status === 401) estado = "negocio";
      else estado = "incierto";
      this.cfg.log?.("bdc_lead", {
        status: r.status,
        estado,
        resultado: resultado || null,
        // El detalle de un 400 llega en ERROR-MESSAGE; puede nombrar datos del cliente.
        error: r.status === 400 ? sinDigitos(r.headers.get("ERROR-MESSAGE")) : undefined,
        // Solo los nombres de los campos (no los valores): para saber si el BDC devuelve el correo del asesor (C-06).
        campos: Object.keys(cuerpo ?? {}),
        con_asesor: conAsesor,
        asesor_4_4: !!asesorAgencia,
        buro: buro ? (buro.score == null ? "sin_score" : scoreBajo ? "bajo" : "ok") : "no_consultado",
        celular: enmascarar(cel),
      });
      break;
    }
    if (estado === "listas_negras") return res("negocio", { asesor: null, motivo: "listas_negras" }, "cliente en listas negras");
    if (estado === "negocio") return res("negocio", null, "el BDC rechazó el lead");
    // Si el POST trae el correo del asesor asignado (documento del cliente, 18/11), se pasa al flujo.
    const kCorreo = Object.keys(cuerpo ?? {}).find((k) => /mail|correo/i.test(k));
    const correoBdc = kCorreo ? String(cuerpo[kCorreo] ?? "").trim().toLowerCase() : "";
    const ids = {
      buro: buro ? { score: buro.score, recommendation: buro.recommendation, score_bajo: scoreBajo } : null,
      id_prospecto: cuerpo.id_prospecto ?? null,
      id_usuario_bdc: cuerpo.id_usuario ?? null,
      correo_asesor_bdc: correoBdc || null,
    };
    // Score bajo: el mensaje final no presenta asesor ni agencia.
    const asesorVisible = scoreBajo ? null : asesorAgencia;
    if (estado === "registrado") return res("ok", { asesor: asesorVisible, ...ids });
    // Incierto: no se reenvía. Si 4.5 ya devuelve asesor, el lead entró.
    const v = await this.existeAsesor(l.id_marca, cel, l.cedula);
    return v.tipo === "ok"
      ? res("ok", { asesor: scoreBajo ? null : v.data as Asesor, ...ids })
      : res("incierto", { asesor: asesorVisible, ...ids });
  }

  // Precalificación con el proveedor de crédito (sección 6). null si está apagada, falta la cédula o el modelo, o el
  // proveedor no responde; con respuesta sin score devuelve score null (el lead sigue el flujo normal).
  async consultarBuro(l: LeadEntrada, cel: string): Promise<Buro | null> {
    const cfg = this.cfg.buro;
    const cedula = String(l.cedula ?? "").trim();
    if (!cfg?.habilitado || !/^\d{10,13}$/.test(cedula)) return null;
    const ms = await this.modelos(l.id_marca);
    const lista = (ms.tipo === "ok" ? ms.data : []) as { id_modelo?: unknown; nombre?: unknown; precio?: unknown }[];
    const m = lista.find((x) => String(x.id_modelo) === String(l.id_modelo));
    if (!m) {
      this.cfg.log?.("buro_sin_modelo", { id_modelo: String(l.id_modelo) });
      return null;
    }
    const body = JSON.stringify({
      firstName: (l.nombres || "Cliente WhatsApp").slice(0, 120),
      lastName: null,
      city: l.ciudad || null,
      email: null,
      phoneNumber: cel,
      nationalID: cedula,
      dealership: "cct",
      series: null,
      model: String(m.nombre ?? ""),
      brand: "Sinotruk",
      price: Number(m.precio) || 0,
      initial: montoEntrada(l.entrada),
      origin: "frombutton",
      ruc_company: null,
    });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.authValue) headers[cfg.authHeader || "Authorization"] = cfg.authValue;
    try {
      const r = await this.llamar(cfg.url, { method: "POST", headers, body }, cfg.timeoutMs ?? 15_000);
      let j: { so_id?: unknown; score?: unknown; recommendation?: unknown; status?: unknown } = {};
      try {
        j = await r.json();
      } catch {
        j = {};
      }
      const score = Number.parseInt(String(j.score ?? "").replace(/\D/g, ""), 10);
      const b: Buro = {
        so_id: j.so_id == null ? null : String(j.so_id),
        score: Number.isFinite(score) ? score : null,
        recommendation: j.recommendation == null ? null : String(j.recommendation),
      };
      // Sin datos del cliente en el log: solo el estado y el resultado.
      this.cfg.log?.("buro", { status: r.status, estado: String(j.status ?? ""), con_score: b.score != null, recommendation: b.recommendation });
      return b;
    } catch (e) {
      this.cfg.log?.("buro_red", { error: String(e) });
      return null;
    }
  }
}

export interface Buro {
  so_id: string | null;
  score: number | null;
  recommendation: string | null;
}

// Entrada escrita por el cliente («5000», «$5.000», «10 mil», «no sé») → número; 0 si no da entrada.
export function montoEntrada(v: unknown): number {
  const t = String(v ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const m = t.match(/(\d[\d.,]*)\s*(mil|k)?\b/);
  if (!m) return 0;
  let n = m[1];
  // «5.000» o «5,000» son miles; «5000.50» deja los centavos.
  if (/^\d{1,3}([.,]\d{3})+$/.test(n)) n = n.replace(/[.,]/g, "");
  else n = n.replace(/,/g, ".");
  const x = Number.parseFloat(n) * (m[2] ? 1000 : 1);
  return Number.isFinite(x) ? Math.round(x) : 0;
}

export interface LeadEntrada {
  id_marca: number;
  celular: string;
  cedula?: string | null;
  nombres?: string | null;
  id_modelo: string | number;
  id_agencia?: string | number | null;
  ciudad?: string | null;
  notas?: string | null;
  entrada?: string | null;
}

export interface LeadSalida {
  asesor: Asesor | null;
  // id_prospecto: número del prospecto en el BDC; id_usuario_bdc: usuario del BDC que lo
  // atiende (no trae correo: el correo sale de 4.4/4.5).
  id_prospecto?: string | null;
  id_usuario_bdc?: string | null;
  motivo?: "listas_negras";
  correo_asesor_bdc?: string | null;
  buro?: { score: number | null; recommendation: string | null; score_bajo: boolean } | null;
  // Lead no gestionado omitido porque 4.5 ya devolvía asesor (AP-35).
  ya_registrado?: boolean;
}

const sinDigitos = (v: string | null) =>
  v ? v.replace(/\S+@\S+/g, "[correo]").replace(/\d/g, "#").slice(0, 160) : null;

export interface Asesor {
  id: string;
  nombre: string;
  correo: string;
  celular: string;
  id_agencia: number;
  agencia: string;
  direccion: string;
  horario: string;
  // Link de Google Maps de la agencia (ubicacion_agencia de 4.3); el cliente lo pidió en el mensaje del asesor (17/12).
  ubicacion?: string;
}

function asesor(a: Record<string, unknown>): Asesor {
  return {
    id: String(a.id_usuario ?? ""),
    nombre: String(a.nombre_usuario ?? ""),
    correo: String(a.email_usuario ?? "").toLowerCase(),
    celular: String(a.celular_usuario ?? ""),
    id_agencia: Number(a.id_agencia ?? 0),
    agencia: String(a.nombre_agencia ?? ""),
    direccion: String(a.direccion_agencia ?? ""),
    horario: String(a.horario_agencia ?? "").replace(/\r\n/g, "\n"),
  };
}

// URL del PDF de la ficha (columna URL_FICHA_TECNICA de botwa_modelos, doc nuevo del cliente);
// se lee sin importar mayúsculas/minúsculas. null si no viene o está vacía.
export function urlFicha(m: Record<string, unknown>): string | null {
  const k = Object.keys(m).find((x) => x.toLowerCase() === "url_ficha_tecnica");
  const v = k ? String(m[k] ?? "").trim() : "";
  return v || null;
}

// La ficha llega como texto con JSON adentro y con escapes de Markdown (`info\_base`, `\[`),
// que rompen JSON.parse. Se quitan los escapes, se parsea, se compacta (valores repetidos
// por versión → uno; «No especificado» fuera) y se recorta por secciones completas.
export function parsearFicha(v: unknown, max = 4000): unknown {
  if (v == null || v === "") return null;
  let obj: unknown = v;
  if (typeof v === "string") {
    const limpio = v.replace(/\\([_\[\]*#\-])/g, "$1");
    try {
      obj = JSON.parse(limpio);
    } catch {
      // Comillas de pulgadas sin escapar («Aros Rin 18""»): se escapan y se intenta otra vez.
      try {
        obj = JSON.parse(limpio.replace(/([0-9A-Za-z])""(?=\s*[,\]}])/g, '$1\\""'));
      } catch {
        return limpio.slice(0, max);
      }
    }
  }
  const c = compactar(obj);
  return JSON.stringify(c).length <= max ? c : recortar(c, max);
}

const NO_DATO = /^(no especificado|n\/a|-|)$/i;

function compactar(o: unknown): unknown {
  if (Array.isArray(o)) {
    const vals = o.map(compactar).filter((x) => x != null && !(typeof x === "string" && NO_DATO.test(x.trim())));
    const unicos = [...new Set(vals.map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x));
    if (!unicos.length) return null;
    return unicos.length === 1 ? unicos[0] : unicos;
  }
  if (o && typeof o === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const c = compactar(v);
      if (c != null && !(typeof c === "string" && NO_DATO.test(c.trim()))) out[k] = c;
    }
    return Object.keys(out).length ? out : null;
  }
  return o;
}

// Recorta por secciones de primer nivel y, dentro de «especificaciones», por subsección.
function recortar(o: unknown, max: number): unknown {
  if (typeof o !== "object" || o === null) return o;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sub: Record<string, unknown> = {};
      out[k] = sub;
      for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) {
        sub[k2] = v2;
        if (JSON.stringify(out).length > max) {
          delete sub[k2];
          return out;
        }
      }
    } else {
      out[k] = v;
      if (JSON.stringify(out).length > max) {
        delete out[k];
        return out;
      }
    }
  }
  return out;
}

// Texto plano de la ficha para buscar (claves y valores, sin acentos).
export function textoFicha(f: unknown): string {
  const partes: string[] = [];
  const rec = (o: unknown, k = "") => {
    if (o == null) return;
    if (Array.isArray(o)) o.forEach((x) => rec(x, k));
    else if (typeof o === "object") for (const [kk, vv] of Object.entries(o as Record<string, unknown>)) rec(vv, kk);
    else partes.push(`${k.replace(/_/g, " ")} ${o}`);
  };
  rec(f);
  return sinAcentos(partes.join(" | "));
}

// ---------- Búsqueda en todo el catálogo (nombre, marca, segmento o características) ----------

export interface ModeloCatalogo {
  id_modelo: number;
  sku: string;
  nombre: string;
  marca: string;
  id_marca: number;
  segmento: string;
  precio: number;
  moneda: string;
  etiquetas: string[];
  caracteristicas: string;
  imagen: string | null;
  url_ficha: string | null;
  texto: string; // índice de búsqueda; no se devuelve al agente
}

// Etiquetas derivadas del nombre, las características y la ficha.
export function etiquetas(nombre: string, segmento: string, caracteristicas: string, ficha: string): string[] {
  const n = sinAcentos(`${nombre} ${caracteristicas}`);
  const todo = `${n} ${ficha}`;
  const t = new Set<string>();
  const enchufable = /\bphev\b|enchufable/.test(todo);
  if (enchufable) t.add("híbrido enchufable");
  else if (/hibrid/.test(todo)) t.add("híbrido");
  if (!enchufable && !/hibrid/.test(todo) &&
    (/\bev\b|100\s*% electric|electrico\b/.test(n) || (/bateria/.test(ficha) && /autonomia/.test(ficha) && !/combustible|gasolina|diesel/.test(ficha)))) {
    t.add("eléctrico");
  }
  if (/\bdiesel\b/.test(todo)) t.add("diésel");
  else if (!t.has("eléctrico") && /gasolina|octanaje|combustible/.test(todo)) t.add("gasolina");
  // Tracción: el nombre manda; si no la dice, la ficha.
  if (/4x4|awd|4wd/.test(sinAcentos(nombre))) t.add("4x4");
  else if (/4x2/.test(sinAcentos(nombre))) t.add("4x2");
  else if (/4x4|awd|4wd|traccion (total|integral)/.test(todo)) t.add("4x4");
  else if (/traccion (en las )?ruedas delanteras|4x2/.test(todo)) t.add("4x2");
  if (/7 pasajeros|3 filas|tres filas/.test(todo)) t.add("7 pasajeros");
  // Transmisión: el nombre (MT/AT) manda; si no, solo los campos de transmisión de la ficha
  // (el «aire acondicionado automático» no cuenta).
  const nom = sinAcentos(nombre);
  const transmision = (ficha.match(/(?:^|\| )[^|]*(?:transmision|caja)[^|]*/g) ?? []).join(" ");
  if (/\bmt\b|manual/.test(nom)) t.add("manual");
  else if (/\bat\b|automatic/.test(nom)) t.add("automático");
  else if (/automatic|\bdct\b|\bcvt\b|\bdht\b|\bat\b/.test(transmision)) t.add("automático");
  else if (/manual/.test(transmision)) t.add("manual");
  const seg = sinAcentos(segmento);
  if (seg) t.add(seg.replace("pick up", "pick-up"));
  return [...t];
}

// Sinónimos: cada término de la consulta se expande a lo que puede aparecer en el catálogo.
const SINONIMOS: Record<string, string[]> = {
  electrico: ["electrico", "ev", "bateria"],
  electrica: ["electrico", "ev", "bateria"],
  ev: ["electrico", "ev"],
  hibrido: ["hibrido", "phev", "enchufable"],
  hibrida: ["hibrido", "phev", "enchufable"],
  phev: ["phev", "enchufable"],
  "4x4": ["4x4", "awd", "4wd", "traccion total", "traccion integral"],
  "4x2": ["4x2"],
  camioneta: ["pick-up", "pick up", "suv"],
  pickup: ["pick-up", "pick up"],
  furgoneta: ["van", "furgoneta"],
  van: ["van", "furgoneta"],
  carga: ["van", "furgoneta", "pick-up", "carga"],
  familia: ["7 pasajeros", "3 filas", "suv"],
  familiar: ["7 pasajeros", "3 filas", "suv"],
  diesel: ["diesel"],
  gasolina: ["gasolina"],
  automatico: ["automatico", "dct", "cvt"],
  automatica: ["automatico", "dct", "cvt"],
  manual: ["manual"],
};
const VACIAS = new Set(
  ("quiero un una unos unas el la los las de del que sea con para por me gustaria busco buscando tienen tiene hay algun alguna " +
    "carro carros auto autos vehiculo vehiculos modelo modelos ver info informacion precio precios cuanto cuesta y o en mas mejor " +
    "busco necesito interesa interesado hola buenas favor porfa algo tipo").split(" "),
);

export function terminosConsulta(consulta: string): string[] {
  const q = sinAcentos(consulta).replace(/[^\p{L}\p{N}%\s-]/gu, " ");
  const out: string[] = [];
  // «7 pasajeros» y «3 filas» como frase.
  for (const m of q.matchAll(/(\d+)\s*(pasajeros|puestos|asientos|filas)/g)) out.push(`${m[1]} ${m[2] === "filas" ? "filas" : "pasajeros"}`);
  const enFrase = new Set(out.map((x) => x.split(" ")[0]));
  // Los números de 2+ cifras («02», «08», «70») son parte del nombre del modelo; los de 1 cifra no.
  for (const w of q.split(/\s+/)) {
    if (!w || VACIAS.has(w) || enFrase.has(w) || /^(pasajeros|puestos|asientos|filas)$/.test(w)) continue;
    if (/^\d$/.test(w)) continue;
    // Plurales («eléctricos», «híbridas», «camionetas»): se buscan como el singular del sinónimo (prueba 03/12).
    const singular = w.endsWith("es") && SINONIMOS[w.slice(0, -2)] ? w.slice(0, -2) : w.endsWith("s") && SINONIMOS[w.slice(0, -1)] ? w.slice(0, -1) : w;
    out.push(singular);
  }
  return [...new Set(out)];
}

// Términos de característica: solo cuentan en el nombre o en las etiquetas (la ficha está llena de
// «eléctrico» en elevavidrios o dirección). RELACIONADOS da la coincidencia parcial que sí tiene sentido.
const RELACIONADOS: Record<string, string[]> = {
  electrico: ["hibrido enchufable"],
  electrica: ["hibrido enchufable"],
  ev: ["hibrido enchufable"],
  "4x4": ["pick-up"],
};

// Términos cortos («ev», «at», «02») solo cuentan como palabra completa.
function contiene(texto: string, termino: string): boolean {
  if (termino.length > 3) return texto.includes(termino);
  const e = termino.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${e}($|[^a-z0-9])`).test(texto);
}

// Por término: nombre o marca = 4, etiqueta = 3, solo en la ficha o las características = 1, nada = 0.
export function puntosPorTermino(m: ModeloCatalogo, terminos: string[]): number[] {
  const nombre = sinAcentos(`${m.nombre} ${m.marca}`);
  const tags = sinAcentos(m.etiquetas.join(" | "));
  return terminos.map((t) => {
    const esCaracteristica = t in SINONIMOS || /^\d+ (pasajeros|filas)$/.test(t);
    let p = 0;
    for (const a of (SINONIMOS[t] ?? [t]).map((x) => x.trim())) {
      if (contiene(nombre, a)) p = Math.max(p, 4);
      else if (contiene(tags, a)) p = Math.max(p, 3);
      else if (!esCaracteristica && contiene(m.texto, a)) p = Math.max(p, 1);
    }
    if (!p && (RELACIONADOS[t] ?? []).some((r) => contiene(tags, r))) p = 1;
    return p;
  });
}

// WhatsApp solo acepta JPG o PNG. foto_agencia llega por el optimizador de imágenes del sitio (_next/image), que
// entrega JPG si quien la pide no acepta WebP; un .webp directo del CDN se pasa por ese mismo optimizador.
// Se pide a 1080 px (la original pesa varios MB). null si no viene.
export function fotoAgencia(v: unknown): string | null {
  const url = String(v ?? "").replace(/\s+/g, "");
  if (!/^https?:\/\//i.test(url)) return null;
  if (/\/_next\/image\?/i.test(url)) return url.replace(/([?&])w=\d+/i, "$1w=1080");
  if (/\.webp(\?|$)/i.test(url)) return `https://vehicentro.com/_next/image?url=${encodeURIComponent(url)}&w=1080&q=75`;
  return url;
}

export type Objecion = { objecion: string; respuesta: string };

// Formato del cliente: Objeción N: "…" Respuesta: "…" (texto libre, puede pasar de 30 000 caracteres).
export function parsearObjeciones(texto: string): Objecion[] {
  const limpiar = (t: string) => t.replace(/\s+/g, " ").trim().replace(/^["“”«]+|["“”»]+$/g, "").trim();
  return texto.split(/(?=Objeci[oó]n\s*\d+\s*:)/i)
    .map((b) => b.replace(/^Objeci[oó]n\s*\d+\s*:/i, ""))
    .map((b) => {
      const [o, ...r] = b.split(/Respuesta\s*:/i);
      return { objecion: limpiar(o ?? "").slice(0, 400), respuesta: limpiar(r.join(" ")).slice(0, 1500) };
    })
    .filter((x) => x.objecion && x.respuesta);
}

// Las 4 objeciones que más palabras comparten con la consulta; sin coincidencias, las 4 primeras.
export function objecionesParecidas(todas: Objecion[], consulta: string, n = 4): Objecion[] {
  const palabras = (t: string) => new Set(sinAcentos(t).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4));
  const q = palabras(consulta);
  const puntuadas = todas.map((o, i) => {
    const w = [...palabras(o.objecion + " " + o.respuesta)];
    let p = 0;
    for (const x of q) if (w.some((y) => y.startsWith(x.slice(0, 5)) || x.startsWith(y.slice(0, 5)))) p++;
    return { o, i, p };
  });
  const con = puntuadas.filter((x) => x.p > 0).sort((a, b) => b.p - a.p || a.i - b.i);
  return (con.length ? con : puntuadas).slice(0, n).map((x) => x.o);
}
