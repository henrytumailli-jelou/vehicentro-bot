// Sincronización diaria del catálogo del BDC con Jelou Shop (T027, D-30, D-35).
// Mismas reglas que scripts/shop-catalogo/cargar.py: SKU = VEH-<id_modelo>, categoría = marca (y, en
// camiones, una por segmento), precio en USD sin impuesto, stock ilimitado y descripción =
// características + ficha técnica completa en texto + URL del PDF de la ficha si existe.
// Sin dependencias del runtime de Functions para poder probarlo solo.

import type { Bdc, Resultado } from "./bdc.ts";

export const PREFIJO = "VEH-";

export interface ShopConfig {
  baseUrl: string; // https://gateway.jelou.ai/ecommerce
  appId: string; // id de la tienda (no es secreto)
  apiKey: string; // clave de API de la company (secreto)
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export interface ProductoShop {
  sku: string;
  name: string;
  description: string;
  price: number;
  has_tax: boolean;
  status: boolean;
  stock_type: "unlimited";
  categories: string[];
  images?: string[];
}

export interface Resumen {
  modelos_bdc: number;
  creados: string[];
  actualizados: string[];
  desactivados: string[];
  sin_cambios: number;
  fallidos: string[]; // SKUs que el Shop rechazó (o de un lote que no respondió)
}

// Upsert por SKU del Shop: POST /v2/apps/{app_id}/batch/products/upsert_by_sku (doc «Crear y
// actualizar productos»; el CLI usa la misma ruta). Con X-Sync: true responde el resultado por
// producto, con un máximo de 50 productos por solicitud.
export const LOTE_UPSERT = 50;

export interface ResultadoUpsert {
  ok: boolean;
  fallidos: { sku: string; error: string }[];
}

// Límite de la descripción. La doc del upsert del Shop no fija un máximo para `description`;
// se corta en un tamaño prudente para la búsqueda y la vista «Ver detalles».
export const LIMITE_DESCRIPCION = 4000;

// Marcas cuyos productos llevan además una categoría por segmento («SINOTRUK CAMIONES · PESADO»),
// para que el bot muestre los camiones por categoría antes del carrusel.
const MARCAS_CON_SEGMENTO = new Set(["SINOTRUK CAMIONES"]);

// «1 ULTRA LIVIANO» → «ULTRA LIVIANO».
export const segmentoLimpio = (s: unknown) => String(s ?? "").replace(/^\s*\d+\s*[.)-]?\s*/, "").trim();

export function categorias(marca: string, segmento: unknown): string[] {
  const seg = segmentoLimpio(segmento);
  return MARCAS_CON_SEGMENTO.has(marca.trim().toUpperCase()) && seg ? [marca, `${marca} · ${seg}`] : [marca];
}

// Secciones de la ficha en orden de prioridad (si no cabe todo, se cortan las del final).
const PRIORIDAD = ["motor", "transmision", "traccion", "pesos", "capacidades", "dimensiones", "seguridad", "suspension", "direccion", "frenos"];
const TITULOS: Record<string, string> = {
  motor: "Motor", transmision: "Transmisión", traccion: "Tracción", pesos: "Pesos y capacidad", capacidades: "Capacidades",
  dimensiones: "Dimensiones", seguridad: "Seguridad", suspension: "Suspensión", direccion: "Dirección", frenos: "Frenos",
  tecnologia: "Tecnología", equipo_exterior: "Equipo exterior", equipo_interior: "Equipo interior", confort: "Confort",
  colores: "Colores",
};
// Palabras de las claves que se muestran con tilde o en mayúsculas.
const PALABRAS: Record<string, string> = {
  maxima: "máxima", maximo: "máximo", minimo: "mínimo", minima: "mínima", transmision: "transmisión", traccion: "tracción",
  direccion: "dirección", suspension: "suspensión", bateria: "batería", autonomia: "autonomía", numero: "número",
  aceleracion: "aceleración", energia: "energía", tecnologia: "tecnología", camara: "cámara", funcion: "función",
  conduccion: "conducción", emision: "emisión", emisiones: "emisiones", electrico: "eléctrico", electricos: "eléctricos",
  electrica: "eléctrica", electronica: "electrónica", automatico: "automático", automatica: "automática", proporcion: "proporción",
  compresion: "compresión", inyeccion: "inyección", neumatico: "neumático", neumaticos: "neumáticos", vehicular: "vehicular",
  vehiculo: "vehículo", posicion: "posición", deteccion: "detección", proteccion: "protección", iluminacion: "iluminación",
  informacion: "información", calefaccion: "calefacción", ventilacion: "ventilación", angulo: "ángulo", vacio: "vacío",
  util: "útil", via: "vía", tactil: "táctil", rapida: "rápida", trafico: "tráfico", colision: "colisión",
  monitorizacion: "monitorización", senal: "señal", tamano: "tamaño", reparacion: "reparación", electronico: "electrónico",
  panoramico: "panorámico", porton: "portón", ninos: "niños", ecologico: "ecológico", sincronico: "sincrónico",
  sobrealimentacion: "sobrealimentación", atras: "atrás", retencion: "retención", inalambrico: "inalámbrico",
  hibrido: "híbrido", vehiculos: "vehículos",
  kw: "kW", hp: "HP", nm: "Nm", rpm: "rpm", km: "km", kwh: "kWh", mm: "mm", kg: "kg", lt: "L", l: "L", gal: "gal",
  usb: "USB", led: "LED", abs: "ABS", ebd: "EBD", esp: "ESP", ac: "AC", ca: "CA", wltp: "WLTP", ptc: "PTC", epas: "EPAS",
};

const etiqueta = (clave: string) => {
  const t = clave.split("_").filter(Boolean).map((w) => PALABRAS[w.toLowerCase()] ?? w).join(" ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const valorTexto = (v: unknown): string =>
  Array.isArray(v) ? v.map(valorTexto).filter(Boolean).join(", ") : v == null || typeof v === "object" ? "" : String(v).trim();

// Pares «Etiqueta: valor» de una sección; los objetos anidados se aplanan con su etiqueta como prefijo.
function pares(o: unknown, prefijo = ""): string[] {
  if (o == null) return [];
  if (typeof o !== "object" || Array.isArray(o)) {
    const v = valorTexto(o);
    return v ? [prefijo ? `${prefijo}: ${v}` : v] : [];
  }
  const out: string[] = [];
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (v && typeof v === "object" && !Array.isArray(v)) out.push(...pares(v, prefijo ? `${prefijo} ${etiqueta(k).toLowerCase()}` : etiqueta(k)));
    else {
      const t = valorTexto(v);
      if (t) out.push(`${prefijo ? `${prefijo} ${etiqueta(k).toLowerCase()}` : etiqueta(k)}: ${t}`);
    }
  }
  return out;
}

// Ficha ya parseada → secciones legibles [título, líneas], en orden de prioridad.
// Se omite info_base (marca/modelo ya están en el producto) y «versiones: Estándar».
export function seccionesFicha(ficha: unknown): [string, string[]][] {
  if (!ficha || typeof ficha !== "object" || Array.isArray(ficha)) return [];
  const f = ficha as Record<string, unknown>;
  const secciones: [string, string, string[]][] = [];
  const general: string[] = [];
  const agregar = (clave: string, v: unknown) => {
    const lineas = pares(v);
    if (lineas.length) secciones.push([clave, TITULOS[clave] ?? etiqueta(clave), lineas]);
  };
  for (const [k, v] of Object.entries(f)) {
    if (k === "info_base") continue;
    if (k === "especificaciones" && v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) agregar(k2, v2);
    } else if (v && typeof v === "object" && !Array.isArray(v)) agregar(k, v);
    else {
      const t = valorTexto(v);
      if (t && !/^est[aá]ndar$/i.test(t)) general.push(`${k.startsWith("versiones") ? "Versiones" : etiqueta(k)}: ${t}`);
    }
  }
  const orden = (k: string) => {
    const i = PRIORIDAD.indexOf(k);
    return i < 0 ? PRIORIDAD.length : i;
  };
  secciones.sort((a, b) => orden(a[0]) - orden(b[0])); // sort estable: el resto conserva su orden
  const out: [string, string[]][] = secciones.map(([, t, l]) => [t, l]);
  return general.length ? [["General", general], ...out] : out;
}

// deno-lint-ignore no-explicit-any
export function producto(marca: string, m: any): ProductoShop {
  const inicio: string[] = [];
  if (m.caracteristicas) inicio.push(String(m.caracteristicas).trim());
  const fin: string[] = [`Marca: ${marca} · Segmento: ${m.segmento || "-"}`];
  if (m.url_ficha) fin.push(`Ficha técnica (PDF): ${String(m.url_ficha).trim()}`);
  // La ficha va completa mientras quepa en el límite; si no, por secciones en orden de prioridad
  // y la última cortada por líneas. Las características, la marca y el PDF no se cortan.
  const fijo = [...inicio, ...fin].join("\n\n").length + 2;
  let libre = LIMITE_DESCRIPCION - fijo - "Ficha técnica\n\n".length;
  const bloques: string[] = [];
  for (const [titulo, lineas] of seccionesFicha(m.ficha)) {
    let bloque = titulo;
    for (const l of lineas) {
      const extra = `\n• ${l}`;
      if (bloque.length + extra.length + 2 > libre) break;
      bloque += extra;
    }
    if (bloque === titulo) break;
    bloques.push(bloque);
    libre -= bloque.length + 2;
    if (bloque.split("\n").length - 1 < lineas.length) break;
  }
  const partes = [...inicio, ...(bloques.length ? [`Ficha técnica\n\n${bloques.join("\n\n")}`] : []), ...fin];
  // La marca en el nombre ayuda a la búsqueda del Shop y se ve en el carrusel.
  let nombre = String(m.nombre ?? "").trim();
  const prefijo = marca.split(/\s+/)[0];
  if (!nombre.toUpperCase().includes(prefijo.toUpperCase())) nombre = `${prefijo} ${nombre}`;
  return {
    sku: `${PREFIJO}${m.id_modelo}`,
    name: nombre,
    description: partes.join("\n\n").slice(0, LIMITE_DESCRIPCION),
    price: Number(m.precio) || 0,
    has_tax: false,
    status: true,
    stock_type: "unlimited",
    categories: categorias(marca, m.segmento),
  };
}

const normal = (s: unknown) => String(s ?? "").replace(/\r\n/g, "\n").trim();

export class Shop {
  constructor(private cfg: ShopConfig) {}

  private async pedir(ruta: string, cuerpo: unknown, cabeceras: Record<string, string> = {}): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs ?? 15_000);
    try {
      return await (this.cfg.fetch ?? fetch)(`${this.cfg.baseUrl}/v2/apps/${this.cfg.appId}${ruta}`, {
        method: "POST",
        headers: { "x-api-key": this.cfg.apiKey, "Content-Type": "application/json", ...cabeceras },
        body: JSON.stringify(cuerpo),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(t);
    }
  }

  // Productos VEH-* de la tienda con sus fotos; null si el Shop no responde.
  // deno-lint-ignore no-explicit-any
  async actuales(): Promise<any[] | null> {
    try {
      const r = await this.pedir("/products/search?page=1&limit=200", {
        search: { value: PREFIJO },
        includes: [{ relation: "media" }, { relation: "categories" }],
      });
      if (!r.ok) {
        this.cfg.log?.("shop_listar", { status: r.status });
        return null;
      }
      const j = await r.json();
      const filas = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.data) ? j.data.data : [];
      // deno-lint-ignore no-explicit-any
      return filas.filter((p: any) => String(p?.sku ?? "").startsWith(PREFIJO));
    } catch (e) {
      this.cfg.log?.("shop_listar_error", { error: String(e) });
      return null;
    }
  }

  // Por lotes de 50 con resultado por producto. Si un lote no responde, sus SKUs cuentan como
  // fallidos y se sigue con el siguiente; un 202 sin detalle (modo asíncrono) se toma como aceptado.
  async upsert(recursos: ProductoShop[]): Promise<ResultadoUpsert> {
    const fallidos: ResultadoUpsert["fallidos"] = [];
    for (let i = 0; i < recursos.length; i += LOTE_UPSERT) {
      const lote = recursos.slice(i, i + LOTE_UPSERT);
      const n = i / LOTE_UPSERT + 1;
      try {
        const r = await this.pedir("/batch/products/upsert_by_sku", { resources: lote }, { "X-Sync": "true" });
        // deno-lint-ignore no-explicit-any
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok) {
          this.cfg.log?.("shop_upsert", { lote: n, status: r.status, n: lote.length, error: String(j?.message ?? "").slice(0, 200) });
          for (const p of lote) fallidos.push({ sku: p.sku, error: `HTTP ${r.status}` });
          continue;
        }
        // deno-lint-ignore no-explicit-any
        const malos = (Array.isArray(j?.failed) ? j.failed : []).map((f: any) => ({ sku: String(f?.sku ?? ""), error: String(f?.error ?? "").slice(0, 200) }));
        fallidos.push(...malos);
        this.cfg.log?.("shop_upsert", { lote: n, status: r.status, n: lote.length, fallidos: malos });
      } catch (e) {
        this.cfg.log?.("shop_upsert_error", { lote: n, n: lote.length, error: String(e) });
        for (const p of lote) fallidos.push({ sku: p.sku, error: String(e).slice(0, 200) });
      }
    }
    return { ok: fallidos.length === 0, fallidos };
  }
}

// Fail-closed: si el BDC o el Shop no responden, o el BDC devuelve un catálogo vacío,
// no se toca la tienda (nunca se desactiva el catálogo por una caída).
export async function sincronizar(bdc: Bdc, shop: Shop, log?: ShopConfig["log"]): Promise<Resultado<Resumen>> {
  const ms = await bdc.marcas();
  if (ms.tipo !== "ok") return { ok: false, tipo: "indisponible", data: null, mensaje: "marcas sin respuesta" };
  const deseados: { p: ProductoShop; imagenes: string[] }[] = [];
  for (const mk of ms.data ?? []) {
    const r = await bdc.modelos(Number(mk.id), undefined, 100_000); // ficha completa
    if (r.tipo !== "ok" && r.tipo !== "vacio") {
      return { ok: false, tipo: "indisponible", data: null, mensaje: `modelos de ${mk.nombre} sin respuesta` };
    }
    // deno-lint-ignore no-explicit-any
    for (const m of (r.data ?? []) as any[]) deseados.push({ p: producto(String(mk.nombre), m), imagenes: m.imagenes ?? [] });
  }
  if (!deseados.length) return { ok: false, tipo: "negocio", data: null, mensaje: "el BDC devolvió 0 modelos; no se toca la tienda" };

  const actuales = await shop.actuales();
  if (actuales == null) return { ok: false, tipo: "indisponible", data: null, mensaje: "el Shop no responde" };
  // deno-lint-ignore no-explicit-any
  const porSku = new Map<string, any>(actuales.map((p) => [String(p.sku), p]));

  const resumen: Resumen = { modelos_bdc: deseados.length, creados: [], actualizados: [], desactivados: [], sin_cambios: 0, fallidos: [] };
  const cambios: ProductoShop[] = [];
  for (const { p, imagenes } of deseados) {
    const a = porSku.get(p.sku);
    if (!a) {
      cambios.push({ ...p, images: imagenes });
      resumen.creados.push(p.sku);
      continue;
    }
    // deno-lint-ignore no-explicit-any
    const cat = new Set((a.categories ?? []).map((c: any) => normal(c?.name ?? c).toUpperCase()));
    // Basta con que tenga todas las categorías deseadas: una de más no fuerza actualizaciones diarias.
    const igual = normal(a.name) === p.name && Number(a.price) === p.price && normal(a.description) === normal(p.description) &&
      Boolean(a.status) === true && p.categories.every((c) => cat.has(normal(c).toUpperCase()));
    const sinFotos = !(a.media ?? []).length && imagenes.length > 0;
    if (igual && !sinFotos) {
      resumen.sin_cambios++;
      continue;
    }
    // Las fotos solo van cuando el producto no tiene ninguna: repetirlas las duplicaría.
    cambios.push(sinFotos ? { ...p, images: imagenes } : p);
    resumen.actualizados.push(p.sku);
  }
  const vigentes = new Set(deseados.map((d) => d.p.sku));
  for (const a of actuales) {
    if (!vigentes.has(String(a.sku)) && a.status) {
      // Un modelo que ya no está en el BDC se desactiva (reversible), nunca se borra.
      cambios.push({
        sku: String(a.sku), name: normal(a.name), description: normal(a.description), price: Number(a.price) || 0,
        has_tax: false, status: false, stock_type: "unlimited",
        // deno-lint-ignore no-explicit-any
        categories: (a.categories ?? []).map((c: any) => c?.name ?? c).filter(Boolean),
      });
      resumen.desactivados.push(String(a.sku));
    }
  }
  const up = cambios.length ? await shop.upsert(cambios) : { ok: true, fallidos: [] };
  resumen.fallidos = up.fallidos.map((f) => f.sku);
  log?.("shop_sync", {
    modelos: resumen.modelos_bdc, creados: resumen.creados.length, actualizados: resumen.actualizados.length,
    desactivados: resumen.desactivados.length, fallidos: resumen.fallidos, ok: up.ok,
  });
  return up.ok ? { ok: true, tipo: "ok", data: resumen } : {
    ok: false, tipo: "indisponible", data: resumen,
    mensaje: `el Shop rechazó ${up.fallidos.length} de ${cambios.length} productos: ${up.fallidos.map((f) => `${f.sku} (${f.error})`).join("; ").slice(0, 500)}`,
  };
}
