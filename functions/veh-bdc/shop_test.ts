import { assert, assertEquals } from "jsr:@std/assert@1";
import type { Bdc } from "./bdc.ts";
import { LIMITE_DESCRIPCION, producto, seccionesFicha, Shop, sincronizar } from "./shop.ts";

// BDC simulado: solo marcas() y modelos(), con la forma que devuelve bdc.ts.
// deno-lint-ignore no-explicit-any
function bdcFalso(marcas: any, modelos: Record<number, any>): Bdc {
  return {
    marcas: () => Promise.resolve(marcas),
    modelos: (id: number) => Promise.resolve(modelos[id] ?? { ok: true, tipo: "vacio", data: [] }),
  } as unknown as Bdc;
}

// Shop simulado: guarda lo que se envía al upsert. Solo responde en las rutas reales del Shop
// (cualquier otra da 404, como el gateway). `upsertStatus` es el status o arma la respuesta de cada lote.
// deno-lint-ignore no-explicit-any
type Lote = (recursos: any[], n: number) => Response;
// deno-lint-ignore no-explicit-any
function shopFalso(actuales: any[] | "caido", upsertStatus: number | Lote = 200) {
  // deno-lint-ignore no-explicit-any
  const enviados: any[] = [];
  const llamadas: string[] = [];
  const urls: string[] = [];
  const cabeceras: Headers[] = [];
  let lotes = 0;
  const f: typeof fetch = (url, init) => {
    const u = String(url);
    urls.push(u);
    llamadas.push(u.includes("upsert") ? "upsert" : "search");
    if (u.startsWith("https://x/v2/apps/app/products/search")) {
      if (actuales === "caido") return Promise.resolve(new Response("x", { status: 500 }));
      return Promise.resolve(new Response(JSON.stringify({ data: actuales }), { status: 200 }));
    }
    if (u !== "https://x/v2/apps/app/batch/products/upsert_by_sku" || init?.method !== "POST") {
      return Promise.resolve(new Response("{}", { status: 404 }));
    }
    cabeceras.push(new Headers(init?.headers));
    const recursos = JSON.parse(String(init?.body)).resources;
    enviados.push(...recursos);
    lotes++;
    if (typeof upsertStatus === "function") return Promise.resolve(upsertStatus(recursos, lotes));
    const cuerpo = { count: recursos.length, succeeded: recursos.length, failed_count: 0, failed: [] };
    return Promise.resolve(new Response(JSON.stringify(cuerpo), { status: upsertStatus }));
  };
  const shop = new Shop({ baseUrl: "https://x", appId: "app", apiKey: "k", fetch: f, timeoutMs: 1000 });
  return { shop, enviados, llamadas, urls, cabeceras };
}

const marcas = { ok: true, tipo: "ok", data: [{ id: 3, nombre: "KEYTON" }, { id: 7, nombre: "LYNK & CO" }] };
const m82 = { id_modelo: 82, nombre: "FURGONETA M70L EV", segmento: "VAN", precio: 22990, caracteristicas: "Eléctrica", ficha: null, imagenes: ["https://cdn/a.png"] };
const m139 = { id_modelo: 139, nombre: "LYNK & CO 02", segmento: "SUV", precio: 39890, caracteristicas: "SUV", ficha: null, imagenes: ["https://cdn/b.png"] };
const modelos = {
  3: { ok: true, tipo: "ok", data: [m82] },
  7: { ok: true, tipo: "ok", data: [m139] },
};
// Así queda en la tienda un producto igual al del BDC.
// deno-lint-ignore no-explicit-any
const enTienda = (marca: string, m: any, extra = {}) => {
  const p = producto(marca, m);
  return { sku: p.sku, name: p.name, description: p.description, price: String(p.price), status: true, categories: p.categories.map((name) => ({ name })), media: [{ id: 1 }], ...extra };
};

Deno.test("producto: SKU VEH-<id>, marca en el nombre, categoría = marca, sin impuesto", () => {
  const p = producto("KEYTON", m82);
  assertEquals(p.sku, "VEH-82");
  assertEquals(p.name, "KEYTON FURGONETA M70L EV");
  assertEquals(p.categories, ["KEYTON"]);
  assertEquals(p.has_tax, false);
  assertEquals(producto("LYNK & CO", m139).name, "LYNK & CO 02");
});

// Ficha con la forma real del BDC (camión NLS 2.5 TON), ya parseada.
const fichaCamion = {
  info_base: { marca: "SINOTRUK", modelo: "NLS 2.5 TON" },
  versiones_detectadas: "Estandar",
  especificaciones: {
    equipo_interior: { asiento_piloto_neumatico: "Sí", vidrios_electricos: "Sí" },
    motor: { marca_motor: "WEICHAI", potencia_maxima_hp: "110 HP", combustible: "Diésel" },
    transmision: { marca_transmision: "EATON", numero_marchas: "6 + 1", traccion: "4x2" },
    seguridad: { frenos_servicio: ["De tambor", "100% aire"] },
    dimensiones: { largo_total_OL_mm: "5.224 mm" },
    pesos: { capacidad_carga_kg: "2,500 kg" },
  },
};
const camion = {
  id_modelo: 86, nombre: "CAMION NLS 2.5 TON", segmento: "1 ULTRA LIVIANO", precio: 20490,
  caracteristicas: "Caja Eaton 6+1", ficha: fichaCamion, imagenes: [] as string[],
};

Deno.test("seccionesFicha: secciones en orden de prioridad, etiquetas legibles, sin info_base", () => {
  const s = seccionesFicha(fichaCamion);
  assertEquals(s.map(([t]) => t), ["Motor", "Transmisión", "Pesos y capacidad", "Dimensiones", "Seguridad", "Equipo interior"]);
  assertEquals(s[0][1], ["Marca motor: WEICHAI", "Potencia máxima HP: 110 HP", "Combustible: Diésel"]);
  assertEquals(s[1][1][1], "Número marchas: 6 + 1");
  assertEquals(s[4][1], ["Frenos servicio: De tambor, 100% aire"]);
  assertEquals(seccionesFicha(null), []);
  assertEquals(seccionesFicha("texto que no se pudo parsear"), []);
});

Deno.test("producto: la descripción trae la ficha completa en texto, sin JSON", () => {
  const d = producto("SINOTRUK CAMIONES", camion).description;
  assert(d.startsWith("Caja Eaton 6+1\n\nFicha técnica\n\nMotor\n• Marca motor: WEICHAI"));
  assert(d.includes("Pesos y capacidad\n• Capacidad carga kg: 2,500 kg"));
  assert(d.includes("Equipo interior\n• Asiento piloto neumático: Sí"));
  assert(!/[{}\[\]"]/.test(d));
  assert(d.endsWith("Marca: SINOTRUK CAMIONES · Segmento: 1 ULTRA LIVIANO"));
});

Deno.test("producto: con ficha enorme respeta el límite, corta lo de menor prioridad y conserva el PDF", () => {
  const equipo: Record<string, string> = {};
  for (let i = 0; i < 400; i++) equipo[`accesorio_numero_${i}`] = "Sí";
  const ficha = { especificaciones: { equipo_exterior: equipo, ...fichaCamion.especificaciones } };
  const d = producto("SINOTRUK CAMIONES", { ...camion, ficha, url_ficha: "https://cdn/ficha-86.pdf" }).description;
  assert(d.length <= LIMITE_DESCRIPCION);
  assert(d.includes("Motor\n• Marca motor") && d.includes("Seguridad\n• Frenos servicio"));
  assert(d.includes("Equipo exterior\n• Accesorio número 0: Sí"));
  assert(!d.includes("Accesorio número 399"));
  assert(d.endsWith("Segmento: 1 ULTRA LIVIANO\n\nFicha técnica (PDF): https://cdn/ficha-86.pdf"));
});

Deno.test("producto: sin url_ficha no hay línea del PDF", () => {
  assert(!producto("KEYTON", m82).description.includes("PDF"));
});

Deno.test("producto: camiones llevan la categoría de la marca y la del segmento sin el número", () => {
  assertEquals(producto("SINOTRUK CAMIONES", camion).categories, ["SINOTRUK CAMIONES", "SINOTRUK CAMIONES · ULTRA LIVIANO"]);
  assertEquals(producto("SINOTRUK CAMIONES", { ...camion, segmento: "5 TRACTO" }).categories, ["SINOTRUK CAMIONES", "SINOTRUK CAMIONES · TRACTO"]);
  assertEquals(producto("SINOTRUK CAMIONES", { ...camion, segmento: "" }).categories, ["SINOTRUK CAMIONES"]);
  // Las demás marcas solo llevan la de la marca.
  assertEquals(producto("SINOTRUK CAMIONETAS", { ...m82, segmento: "1 PICK UP" }).categories, ["SINOTRUK CAMIONETAS"]);
});

Deno.test("sync: crea el nuevo con fotos, deja igual el que no cambió y desactiva el que ya no está", async () => {
  const viejo = { sku: "VEH-999", name: "X", description: "d", price: "10", status: true, categories: [{ name: "KEYTON" }], media: [] };
  const { shop, enviados } = shopFalso([enTienda("KEYTON", m82), viejo]);
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.tipo, "ok");
  assertEquals(r.data!.creados, ["VEH-139"]);
  assertEquals(r.data!.sin_cambios, 1);
  assertEquals(r.data!.desactivados, ["VEH-999"]);
  const nuevo = enviados.find((p) => p.sku === "VEH-139");
  assertEquals(nuevo.images, ["https://cdn/b.png"]);
  assertEquals(enviados.find((p) => p.sku === "VEH-999").status, false);
  assert(!enviados.some((p) => p.sku === "VEH-82"));
});

Deno.test("sync: un cambio de precio actualiza sin volver a mandar las fotos", async () => {
  const { shop, enviados } = shopFalso([enTienda("KEYTON", m82, { price: "21000" }), enTienda("LYNK & CO", m139)]);
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.data!.actualizados, ["VEH-82"]);
  assertEquals(enviados.length, 1);
  assertEquals(enviados[0].price, 22990);
  assertEquals(enviados[0].images, undefined);
});

Deno.test("sync: un producto sin fotos las recibe", async () => {
  const { shop, enviados } = shopFalso([enTienda("KEYTON", m82, { media: [] }), enTienda("LYNK & CO", m139)]);
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.data!.actualizados, ["VEH-82"]);
  assertEquals(enviados[0].images, ["https://cdn/a.png"]);
});

Deno.test("sync: todo igual → no llama al upsert", async () => {
  const { shop, llamadas } = shopFalso([enTienda("KEYTON", m82), enTienda("LYNK & CO", m139)]);
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.data!.sin_cambios, 2);
  assertEquals(llamadas.filter((l) => l === "upsert").length, 0);
});

Deno.test("sync: marcas sin respuesta → no toca la tienda", async () => {
  const { shop, llamadas } = shopFalso([]);
  const r = await sincronizar(bdcFalso({ ok: false, tipo: "indisponible", data: null }, modelos), shop);
  assertEquals(r.tipo, "indisponible");
  assertEquals(llamadas.length, 0);
});

Deno.test("sync: una marca sin respuesta → no toca la tienda", async () => {
  const { shop, llamadas } = shopFalso([enTienda("KEYTON", m82)]);
  const r = await sincronizar(bdcFalso(marcas, { 3: modelos[3], 7: { ok: false, tipo: "indisponible", data: null } }), shop);
  assertEquals(r.tipo, "indisponible");
  assertEquals(llamadas.length, 0);
});

Deno.test("sync: el BDC devuelve 0 modelos → no desactiva el catálogo", async () => {
  const { shop, llamadas } = shopFalso([enTienda("KEYTON", m82)]);
  const r = await sincronizar(bdcFalso(marcas, {}), shop);
  assertEquals(r.tipo, "negocio");
  assertEquals(llamadas.length, 0);
});

Deno.test("sync: el Shop no responde al listar → no hace upsert", async () => {
  const { shop, llamadas } = shopFalso("caido");
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.tipo, "indisponible");
  assertEquals(llamadas.filter((l) => l === "upsert").length, 0);
});

Deno.test("sync: el Shop rechaza el upsert → indisponible con el resumen y los SKUs", async () => {
  const { shop } = shopFalso([], 422);
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.tipo, "indisponible");
  assertEquals(r.data!.creados.length, 2);
  assertEquals(r.data!.fallidos, ["VEH-82", "VEH-139"]);
});

// Regresión del 404 diario (desde el 25/11): la ruta era /v2/apps/{app}/batch/products/upsert, que no
// existe. La del Shop es /batch/products/upsert_by_sku (doc y CLI), con X-Sync para el detalle por SKU.
Deno.test("upsert: POST /v2/apps/{app}/batch/products/upsert_by_sku con X-Sync y la clave", async () => {
  const { shop, urls, cabeceras } = shopFalso([]);
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.tipo, "ok");
  assertEquals(urls.filter((u) => u.includes("batch")), ["https://x/v2/apps/app/batch/products/upsert_by_sku"]);
  assertEquals(cabeceras[0].get("X-Sync"), "true");
  assertEquals(cabeceras[0].get("x-api-key"), "k");
});

const unaMarca = { ok: true, tipo: "ok", data: [{ id: 3, nombre: "KEYTON" }] };
const cincuentaYDos = { 3: { ok: true, tipo: "ok", data: Array.from({ length: 52 }, (_, i) => ({ ...m82, id_modelo: 1000 + i })) } };

Deno.test("upsert: lotes de 50; un producto rechazado se reporta por SKU y el resto se aplica", async () => {
  const { shop, enviados, urls } = shopFalso([], (recursos, n) =>
    new Response(
      JSON.stringify(n === 2
        ? { count: recursos.length, succeeded: 1, failed_count: 1, failed: [{ sku: "VEH-1051", status: "failed", error: "The price is invalid" }] }
        : { count: recursos.length, succeeded: recursos.length, failed_count: 0, failed: [] }),
      { status: 200 },
    ));
  const r = await sincronizar(bdcFalso(unaMarca, cincuentaYDos), shop);
  assertEquals(urls.filter((u) => u.includes("batch")).length, 2);
  assertEquals(enviados.length, 52);
  assertEquals(r.tipo, "indisponible");
  assertEquals(r.data!.fallidos, ["VEH-1051"]);
  assert(r.mensaje!.includes("VEH-1051 (The price is invalid)"));
});

Deno.test("upsert: si un lote no responde se reportan sus SKUs y se sigue con el siguiente", async () => {
  const { shop, enviados } = shopFalso([], (recursos, n) =>
    n === 1 ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ count: recursos.length, failed: [] }), { status: 200 }));
  const r = await sincronizar(bdcFalso(unaMarca, cincuentaYDos), shop);
  assertEquals(enviados.length, 52);
  assertEquals(r.data!.fallidos.length, 50);
  assertEquals(r.data!.fallidos[0], "VEH-1000");
});

Deno.test("upsert: un 202 asíncrono sin detalle cuenta como aceptado", async () => {
  const { shop } = shopFalso([], (recursos) => new Response(JSON.stringify({ message: "ok", count: recursos.length, jobs: 1 }), { status: 202 }));
  const r = await sincronizar(bdcFalso(marcas, modelos), shop);
  assertEquals(r.tipo, "ok");
});

const marcaCamiones = { ok: true, tipo: "ok", data: [{ id: 1, nombre: "SINOTRUK CAMIONES" }] };
const modelosCamiones = { 1: { ok: true, tipo: "ok", data: [camion] } };

Deno.test("sync: un camión con sus dos categorías ya en la tienda no se vuelve a actualizar", async () => {
  // El Shop devuelve las categorías en otro orden y con otra caja: sigue siendo igual.
  const { shop, llamadas } = shopFalso([enTienda("SINOTRUK CAMIONES", camion, {
    categories: [{ name: "Sinotruk Camiones · Ultra Liviano" }, { name: "SINOTRUK CAMIONES" }],
  })]);
  const r = await sincronizar(bdcFalso(marcaCamiones, modelosCamiones), shop);
  assertEquals(r.data!.sin_cambios, 1);
  assertEquals(llamadas.filter((l) => l === "upsert").length, 0);
});

Deno.test("sync: un camión que solo tiene la categoría de la marca se actualiza con la del segmento", async () => {
  const { shop, enviados } = shopFalso([enTienda("SINOTRUK CAMIONES", camion, { categories: [{ name: "SINOTRUK CAMIONES" }] })]);
  const r = await sincronizar(bdcFalso(marcaCamiones, modelosCamiones), shop);
  assertEquals(r.data!.actualizados, ["VEH-86"]);
  assertEquals(enviados[0].categories, ["SINOTRUK CAMIONES", "SINOTRUK CAMIONES · ULTRA LIVIANO"]);
});

Deno.test("sync: pide al BDC la ficha completa (sin el recorte de 4000 del bot)", async () => {
  const pedidas: unknown[][] = [];
  const bdc = {
    marcas: () => Promise.resolve(marcas),
    modelos: (...a: unknown[]) => {
      pedidas.push(a);
      return Promise.resolve(modelos[a[0] as 3 | 7]);
    },
  } as unknown as Bdc;
  await sincronizar(bdc, shopFalso([]).shop);
  assertEquals(pedidas[0], [3, undefined, 100_000]);
});
