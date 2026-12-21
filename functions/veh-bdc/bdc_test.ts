import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  _resetToken, Bdc, fotoAgencia, montoEntrada, normalizarCelular, objecionesParecidas, parsearFicha, parsearObjeciones, terminosConsulta, urlFicha,
} from "./bdc.ts";

// BDC simulado solo para las pruebas: responde según la ruta.
type Resp = { status: number; body?: unknown } | "red";
function bdcFalso(rutas: Record<string, Resp | Resp[]>) {
  const llamadas: string[] = [];
  const contador: Record<string, number> = {};
  const f = (url: string | URL | Request, _init?: RequestInit) => {
    const u = String(url);
    const clave = Object.keys(rutas).find((k) => u.includes(k)) ?? "";
    llamadas.push(clave || u);
    const r = rutas[clave];
    const lista = Array.isArray(r) ? r : [r];
    const n = contador[clave] = (contador[clave] ?? -1) + 1;
    const e = lista[Math.min(n, lista.length - 1)];
    if (!e || e === "red") return Promise.reject(new Error("red"));
    return Promise.resolve(new Response(e.body === undefined ? null : JSON.stringify(e.body), { status: e.status }));
  };
  return { f: f as typeof fetch, llamadas };
}
const token = { status: 200, body: { access_token: "t", expires_in: 3600 } };
const nuevo = (f: typeof fetch) => {
  _resetToken();
  return new Bdc({ baseUrl: "https://x", clientId: "a", clientSecret: "b", idConexion: "TESTCLARO", fetch: f, timeoutMs: 1000 });
};
const asesorRow = { id_usuario: "1", nombre_usuario: "A. B.", email_usuario: "ASESOR@vehicentro.com", id_agencia: 2, nombre_agencia: "Ag" };

Deno.test("celular: normaliza 593 y 09; rechaza otros", () => {
  assertEquals(normalizarCelular("+593 99 123 4567"), "0991234567");
  assertEquals(normalizarCelular("0991234567"), "0991234567");
  assertEquals(normalizarCelular("12345"), null);
});

Deno.test("status:error con HTTP 200 es negocio, sin reintento", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, botwa_marcas: { status: 200, body: { status: "error", message: "x" } } });
  const r = await nuevo(f).marcas();
  assertEquals(r.tipo, "negocio");
  assertEquals(llamadas.filter((l) => l === "botwa_marcas").length, 1);
});

Deno.test("data vacía es vacio, no error", async () => {
  const { f } = bdcFalso({ "oauth/token": token, botwa_agencias: { status: 200, body: { status: "success", data: [] } } });
  const r = await nuevo(f).agencias(3, "Quito");
  assertEquals(r.tipo, "vacio");
  assert(r.ok);
});

Deno.test("5xx en lectura: 1 reintento y luego indisponible", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, botwa_marcas: { status: 500 } });
  const r = await nuevo(f).marcas();
  assertEquals(r.tipo, "indisponible");
  assertEquals(llamadas.filter((l) => l === "botwa_marcas").length, 2);
});

Deno.test("401: token nuevo y una repetición", async () => {
  const { f, llamadas } = bdcFalso({
    "oauth/token": token,
    botwa_marcas: [{ status: 401 }, { status: 200, body: { status: "success", data: [{ id: 3, nombre: "K" }] } }],
  });
  const r = await nuevo(f).marcas();
  assertEquals(r.tipo, "ok");
  assertEquals(llamadas.filter((l) => l === "oauth/token").length, 2);
});

Deno.test("agencias: ciudades únicas y filtro sin acentos", async () => {
  const data = [
    { id_agencia: 1, nombre_agencia: "A", ciudad_agencia: "AMBATO", horario_agencia: "L\r\nS" },
    { id_agencia: 2, nombre_agencia: "B", ciudad_agencia: "QUITO" },
    { id_agencia: 3, nombre_agencia: "C", ciudad_agencia: "AMBATO" },
  ];
  const { f } = bdcFalso({ "oauth/token": token, botwa_agencias: { status: 200, body: { status: "success", data } } });
  const r = await nuevo(f).agencias(3, "ambató");
  assertEquals(r.tipo, "ok");
  const d = r.data as { ciudades: string[]; agencias: { horario: string }[] };
  assertEquals(d.ciudades, ["AMBATO", "QUITO"]);
  assertEquals(d.agencias.length, 2);
  assertEquals(d.agencias[0].horario, "L\nS");
});

Deno.test("lead con agencia: asesor de 4.4; en pruebas no envía id_asesor", async () => {
  let enviado = "";
  const { f, llamadas } = bdcFalso({
    "oauth/token": token,
    botwa_asesores: { status: 200, body: { status: "success", data: [asesorRow] } },
    "botwa/TESTCLARO": { status: 201 },
  });
  const espia: typeof fetch = (u, i) => {
    if (String(u).includes("botwa/TESTCLARO")) enviado = String(i?.body ?? "");
    return f(u, i);
  };
  const r = await nuevo(espia).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82, id_agencia: 2, notas: "x".repeat(2000) });
  assertEquals(r.tipo, "ok");
  assertEquals(r.data?.asesor?.correo, "asesor@vehicentro.com");
  assertEquals(enviado.includes("id_asesor"), false);
  assertEquals(JSON.parse(enviado).notas.length, 1000);
  assertEquals(llamadas.filter((l) => l === "botwa/TESTCLARO").length, 1);
});

Deno.test("lead en producción: envía id_agencias e id_asesor de 4.4", async () => {
  let enviado = "";
  const { f } = bdcFalso({
    "oauth/token": token,
    botwa_asesores: { status: 200, body: { status: "success", data: [asesorRow] } },
    "botwa/TESTCLARO": { status: 201 },
  });
  const espia: typeof fetch = (u, i) => {
    if (String(u).includes("botwa/TESTCLARO")) enviado = String(i?.body ?? "");
    return f(u, i);
  };
  _resetToken();
  const b = new Bdc({ baseUrl: "https://x", clientId: "a", clientSecret: "b", idConexion: "TESTCLARO", enviarAsesor: true, fetch: espia, timeoutMs: 1000 });
  await b.lead({ id_marca: 3, celular: "0991234567", id_modelo: 82, id_agencia: 2 });
  const j = JSON.parse(enviado);
  assertEquals(j.id_asesor, "1");
  assertEquals(j.id_agencias, "2");
});

const marcasConCodigo = {
  status: 200,
  body: { status: "success", data: [{ id: 3, nombre: "KEYTON", codigo: "KEY" }, { id: 7, nombre: "LYNK & CO", codigo: "" }] },
};
const porMarca = (f: typeof fetch) => {
  _resetToken();
  return new Bdc({ baseUrl: "https://x", clientId: "a", clientSecret: "b", idConexion: "TESTCLARO", conexionPorMarca: true, fetch: f, timeoutMs: 1000 });
};

Deno.test("lead con conexión por marca (D-32): el POST va al codigo de botwa_marcas", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, botwa_marcas: marcasConCodigo, "botwa/KEY": { status: 201 } });
  const r = await porMarca(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "ok");
  assertEquals(llamadas.filter((l) => l === "botwa/KEY").length, 1);
  assert(!llamadas.some((l) => l.includes("TESTCLARO")));
});

Deno.test("lead con conexión por marca: marca sin codigo → negocio, sin POST", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, botwa_marcas: marcasConCodigo, "botwa/": { status: 201 } });
  const r = await porMarca(f).lead({ id_marca: 7, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "negocio");
  assertEquals(llamadas.filter((l) => l === "botwa/").length, 0);
});

Deno.test("lead con conexión por marca: marcas sin respuesta → indisponible, sin POST", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, botwa_marcas: { status: 500 }, "botwa/": { status: 201 } });
  const r = await porMarca(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "indisponible");
  assertEquals(llamadas.filter((l) => l === "botwa/").length, 0);
});

Deno.test("lead sin conexión por marca: sigue usando BDC_ID_CONEXION y no consulta marcas", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, "botwa/TESTCLARO": { status: 201 } });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "ok");
  assertEquals(llamadas.filter((l) => l === "botwa_marcas").length, 0);
});

Deno.test("lead 201 OK: devuelve id_prospecto e id_usuario del BDC", async () => {
  const { f } = bdcFalso({
    "oauth/token": token,
    "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "100", id_usuario: "200" } },
  });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "ok");
  assertEquals(r.data?.id_prospecto, "100");
  assertEquals(r.data?.id_usuario_bdc, "200");
});

Deno.test("lead 201 LISTAS_NEGRAS: negocio con motivo, sin consultar 4.5", async () => {
  const { f, llamadas } = bdcFalso({
    "oauth/token": token,
    "botwa/TESTCLARO": { status: 201, body: { resultado: "LISTAS_NEGRAS" } },
    botwa_existe_asesor: { status: 200, body: { status: "success", data: [] } },
  });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "negocio");
  assertEquals(r.data?.motivo, "listas_negras");
  assertEquals(llamadas.filter((l) => l === "botwa_existe_asesor").length, 0);
});

Deno.test("lead 201 con resultado desconocido: incierto, se verifica con 4.5 y no se reenvía", async () => {
  const { f, llamadas } = bdcFalso({
    "oauth/token": token,
    "botwa/TESTCLARO": { status: 201, body: { resultado: "PENDIENTE" } },
    botwa_existe_asesor: { status: 200, body: { status: "success", data: [] } },
  });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "incierto");
  assertEquals(llamadas.filter((l) => l === "botwa/TESTCLARO").length, 1);
  assertEquals(llamadas.filter((l) => l === "botwa_existe_asesor").length, 1);
});

Deno.test("lead 400: negocio; el log enmascara dígitos y correos de ERROR-MESSAGE", async () => {
  const logs: Record<string, unknown>[] = [];
  const f: typeof fetch = (u) =>
    Promise.resolve(
      String(u).includes("oauth/token")
        ? new Response(JSON.stringify(token.body), { status: 200 })
        : new Response(JSON.stringify({ resultado: "ERROR" }), { status: 400, headers: { "ERROR-MESSAGE": "cedula 1712345678 de a@b.com invalida" } }),
    );
  _resetToken();
  const b = new Bdc({ baseUrl: "https://x", clientId: "a", clientSecret: "b", idConexion: "TESTCLARO", fetch: f, timeoutMs: 1000, log: (_m, e) => e && logs.push(e) });
  const r = await b.lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "negocio");
  const err = String(logs.find((e) => "error" in e)?.error);
  assert(!/\d/.test(err) && !err.includes("@"), err);
});

Deno.test("lead sin respuesta: NO reenvía; 4.5 vacío → incierto", async () => {
  const { f, llamadas } = bdcFalso({
    "oauth/token": token,
    "botwa/TESTCLARO": "red",
    botwa_existe_asesor: { status: 200, body: { status: "success", data: [] } },
  });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "incierto");
  assertEquals(llamadas.filter((l) => l === "botwa/TESTCLARO").length, 1);
});

Deno.test("lead incierto pero 4.5 ya trae asesor → ok", async () => {
  const { f } = bdcFalso({
    "oauth/token": token,
    "botwa/TESTCLARO": { status: 502 },
    botwa_existe_asesor: { status: 200, body: { status: "success", data: [asesorRow] } },
  });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "ok");
});

Deno.test("lead 400 es negocio y no consulta 4.5", async () => {
  const { f, llamadas } = bdcFalso({ "oauth/token": token, "botwa/TESTCLARO": { status: 400 }, botwa_existe_asesor: { status: 200, body: { status: "success", data: [asesorRow] } } });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82 });
  assertEquals(r.tipo, "negocio");
  assertEquals(llamadas.includes("botwa_existe_asesor"), false);
});

Deno.test("caso negativo del doble: un BDC caído no da ok", async () => {
  const { f } = bdcFalso({ "oauth/token": { status: 500 } });
  const r = await nuevo(f).marcas();
  assertEquals(r.ok, false);
});

Deno.test("ficha: texto con JSON se parsea y se recorta", () => {
  const ficha = JSON.stringify({ a: "1", b: "x".repeat(3000) });
  const r = parsearFicha(ficha, 100) as Record<string, unknown>;
  assertEquals(r.a, "1");
  assertEquals("b" in r, false);
});

// Forma real del BDC: JSON con escapes de Markdown y valores repetidos por versión.
const fichaBdc =
  String.raw`{"info\_base":{"marca":"SINOTRUK","anio":"No especificado"},"versiones\_detectadas":\["4x2","4x4"\],` +
  String.raw`"especificaciones":{"motor":{"tipo\_combustible":\["Diésel","Diésel"\],"potencia\_maxima\_hp":\["180","180"\]}}}`;

Deno.test("ficha del BDC: quita escapes de Markdown, parsea y compacta", () => {
  const r = parsearFicha(fichaBdc) as Record<string, any>;
  assertEquals(r.info_base.marca, "SINOTRUK");
  assertEquals("anio" in r.info_base, false);
  assertEquals(r.versiones_detectadas, ["4x2", "4x4"]);
  assertEquals(r.especificaciones.motor.tipo_combustible, "Diésel");
});

Deno.test("caso negativo: sin quitar los escapes la ficha no es JSON", () => {
  let fallo = false;
  try {
    JSON.parse(fichaBdc);
  } catch {
    fallo = true;
  }
  assert(fallo);
});

const fila = (id: number, nombre: string, segmento: string, caracteristicas: string, ficha: unknown, precio: number) => ({
  id_modelo: id, nombre_modelo: nombre, nombre_segmento: segmento, caracteristicas, precio_venta: precio, moneda: "USD",
  json_ficha_tecnica: JSON.stringify(ficha), imagenes: `https://img/${id}-1.jpg,https://img/${id}-2.jpg`,
});
function catalogoFalso() {
  return bdcFalso({
    "oauth/token": token,
    botwa_marcas: { status: 200, body: { status: "success", data: [{ id: 3, nombre: "KEYTON" }, { id: 7, nombre: "LYNK & CO" }, { id: 9, nombre: "SINOTRUK CAMIONETAS" }] } },
    "botwa_modelos/3": { status: 200, body: { status: "success", data: [fila(82, "FURGONETA M70L EV", "VAN", "", { motor: { almacenamiento_bateria_kwh: "41.86", autonomia_km: "200 Km" } }, 22990)] } },
    "botwa_modelos/7": { status: 200, body: { status: "success", data: [
      fila(139, "LYNK & CO 02", "SUV", "SUV 100% Eléctrico: Autonomía: 435 km", { motor: { tipo_bateria: "NCM" } }, 39890),
      fila(161, "LYNK & CO 08 HALO", "SUV", "SUV Súper Híbrido enchufable, 200 km en modo puramente eléctrico", { motor: { tipo_tren_motriz: "Vehículo híbrido enchufable (PHEV)", octanaje: "92" } }, 45890),
    ] } },
    "botwa_modelos/9": { status: 200, body: { status: "success", data: [
      fila(152, "BOLDEN PICK UP 4X2 MT", "PICK UP", "4x2, Potencia 180 HP", { versiones: ["4x2", "4x4"], motor: { tipo_combustible: "Diésel" }, confort: { aire_acondicionado_automatico: "Sí", elevavidrios_electricos: "Sí" } }, 28990),
      fila(118, "BOLDEN PICK UP 4X4 MT", "PICK UP", "4x4, Potencia 180 HP", { versiones: ["4x2", "4x4"], motor: { tipo_combustible: "Diésel" } }, 31990),
    ] } },
  });
}

Deno.test("buscar por modelo sin marca: encuentra la marca", async () => {
  const r = await nuevo(catalogoFalso().f).buscar("quiero el bolden 4x4");
  const d = r.data as any;
  assertEquals(d.resultados[0].id_modelo, 118);
  assertEquals(d.resultados[0].marca, "SINOTRUK CAMIONETAS");
  assertEquals(d.resultados[0].id_marca, 9);
  assertEquals(d.resultados[0].sku, "VEH-118");
  assertEquals("texto" in d.resultados[0], false);
});

Deno.test("buscar eléctricos: EV primero como exactos; el enchufable como relacionado", async () => {
  const r = await nuevo(catalogoFalso().f).buscar("busco un carro eléctrico");
  const d = r.data as any;
  const exactos = d.resultados.filter((x: any) => x.coincidencia === "exacta").map((x: any) => x.id_modelo).sort((a: number, b: number) => a - b);
  assertEquals(exactos, [82, 139]);
  const r161 = d.resultados.find((x: any) => x.id_modelo === 161);
  assertEquals(r161?.coincidencia, "relacionada");
  assert(!d.resultados.some((x: any) => x.id_modelo === 118));
});

Deno.test("buscar 4x4: la 4x4 exacta; la 4x2 no es exacta aunque su ficha nombre 4x4", async () => {
  const r = await nuevo(catalogoFalso().f).buscar("una camioneta 4x4");
  const d = r.data as any;
  assertEquals(d.resultados[0].id_modelo, 118);
  assertEquals(d.resultados.find((x: any) => x.id_modelo === 152)?.coincidencia, "relacionada");
});

Deno.test("buscar «lynk 08»: el número del modelo cuenta; solo el 08 es exacto", async () => {
  const d = (await nuevo(catalogoFalso().f).buscar("lynk 08")).data as any;
  const exactos = d.resultados.filter((x: any) => x.coincidencia === "exacta").map((x: any) => x.id_modelo);
  assertEquals(exactos, [161]);
});

Deno.test("«eléctrico» no trae una diésel por sus elevavidrios eléctricos; MT no es automático", async () => {
  const d = (await nuevo(catalogoFalso().f).buscar("eléctrico")).data as any;
  assert(!d.resultados.some((x: any) => x.id_modelo === 152));
  const bolden = ((await nuevo(catalogoFalso().f).buscar("bolden 4x2")).data as any).resultados[0];
  assertEquals(bolden.id_modelo, 152);
  assert(bolden.etiquetas.includes("manual"));
  assert(!bolden.etiquetas.includes("automático"));
});

Deno.test("buscar sin términos útiles devuelve todo el catálogo; con marca filtra", async () => {
  const todo = await nuevo(catalogoFalso().f).buscar("quiero ver vehículos");
  assertEquals((todo.data as any).resultados.length, 5);
  const lynk = await nuevo(catalogoFalso().f).buscar("", 7);
  assertEquals((lynk.data as any).resultados.length, 2);
});

Deno.test("buscar algo que no existe es vacio, no error", async () => {
  const r = await nuevo(catalogoFalso().f).buscar("helicóptero");
  assertEquals(r.tipo, "vacio");
  assert(r.ok);
});

Deno.test("buscar con una marca caída es indisponible", async () => {
  const { f } = bdcFalso({
    "oauth/token": token,
    botwa_marcas: { status: 200, body: { status: "success", data: [{ id: 3, nombre: "KEYTON" }] } },
    "botwa_modelos/3": { status: 500 },
  });
  const r = await nuevo(f).buscar("keyton");
  assertEquals(r.tipo, "indisponible");
});

// ---------- URL del PDF de la ficha (columna URL_FICHA_TECNICA, doc nuevo del cliente) ----------

Deno.test("url_ficha: se lee en mayúsculas o minúsculas; vacía o ausente → null; va en modelos y en buscar", async () => {
  const conUrl = { ...fila(86, "CAMION NLS 2.5 TON", "1 ULTRA LIVIANO", "", {}, 20490), URL_FICHA_TECNICA: " https://cdn/ficha-86.pdf " };
  const minus = { ...fila(87, "CAMION NLS 4 TON", "2 LIVIANO", "", {}, 25490), url_ficha_tecnica: "https://cdn/ficha-87.pdf" };
  const vacia = { ...fila(88, "CAMION HOWO", "4 PESADO", "", {}, 60490), URL_FICHA_TECNICA: "" };
  const sin = fila(89, "TRACTO T7H", "5 TRACTO", "", {}, 90490);
  const rutas = {
    "oauth/token": token,
    botwa_marcas: { status: 200, body: { status: "success", data: [{ id: 1, nombre: "SINOTRUK CAMIONES" }] } },
    "botwa_modelos/1": { status: 200, body: { status: "success", data: [conUrl, minus, vacia, sin] } },
  };
  const m = await nuevo(bdcFalso(rutas).f).modelos(1);
  // deno-lint-ignore no-explicit-any
  assertEquals((m.data as any[]).map((x) => x.url_ficha), ["https://cdn/ficha-86.pdf", "https://cdn/ficha-87.pdf", null, null]);
  const b = await nuevo(bdcFalso(rutas).f).buscar("");
  // deno-lint-ignore no-explicit-any
  const porId = Object.fromEntries((b.data as any).resultados.map((x: any) => [x.id_modelo, x.url_ficha]));
  assertEquals(porId, { 86: "https://cdn/ficha-86.pdf", 87: "https://cdn/ficha-87.pdf", 88: null, 89: null });
});

Deno.test("ficha con comillas de pulgadas sin escapar («Rin 18\"\"») se repara y se parsea", () => {
  const texto = String.raw`{"info\_base":{"marca":"SINOTRUK"},"especificaciones":{"equipo\_exterior":{"lista":\["Barras de techo","Llantas y Aros Rin 18"","Luces led"\]}}}`;
  // deno-lint-ignore no-explicit-any
  const r = parsearFicha(texto) as Record<string, any>;
  assertEquals(r.especificaciones.equipo_exterior.lista, ["Barras de techo", 'Llantas y Aros Rin 18"', "Luces led"]);
});

Deno.test("urlFicha: devuelve lo que venga del BDC sin filtrar; vacío → null", () => {
  assertEquals(urlFicha({ URL_FICHA_TECNICA: " www.google.com " }), "www.google.com");
  assertEquals(urlFicha({ url_ficha_tecnica: "https://vehicentro.com/fichas/m70l.pdf" }), "https://vehicentro.com/fichas/m70l.pdf");
  assertEquals(urlFicha({ URL_FICHA_TECNICA: "" }), null);
  assertEquals(urlFicha({}), null);
});

Deno.test("lead: si el POST trae el correo del asesor (C-06) se pasa como correo_asesor_bdc", async () => {
  const { f } = bdcFalso({
    "oauth/token": token,
    "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "9", id_usuario: "7", email_usuario: " Asesor@Vehicentro.com " } },
  });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82, notas: "x" });
  assertEquals(r.tipo, "ok");
  assertEquals(r.data?.correo_asesor_bdc, "asesor@vehicentro.com");
});

Deno.test("lead: sin correo en el POST, correo_asesor_bdc es null", async () => {
  const { f } = bdcFalso({ "oauth/token": token, "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "9" } } });
  const r = await nuevo(f).lead({ id_marca: 3, celular: "0991234567", id_modelo: 82, notas: "x" });
  assertEquals(r.data?.correo_asesor_bdc, null);
});

Deno.test("terminosConsulta: plurales de características se buscan en singular", () => {
  assertEquals(terminosConsulta("tiene carros eléctricos?"), ["electrico"]);
  assertEquals(terminosConsulta("híbridas 4x4"), ["hibrida", "4x4"]);
  assertEquals(terminosConsulta("camionetas automáticas"), ["camioneta", "automatica"]);
  assertEquals(terminosConsulta("bolden"), ["bolden"]);
});

const textoObjeciones = 'Objeción 1: "Es marca china, prefiero marcas japonesas" Respuesta: "Lynk & Co es de Geely, con tecnología Volvo." ' +
  'Objeción 2: "¿Y los repuestos?" Respuesta: "Tenemos stock de repuestos en todas las agencias." ' +
  'Objeción 3: "Es muy caro" Respuesta: "Incluye 5 años de garantía."';

Deno.test("objeciones: parsea el formato del cliente y elige las parecidas", () => {
  const o = parsearObjeciones(textoObjeciones);
  assertEquals(o.length, 3);
  assertEquals(o[0].objecion, "Es marca china, prefiero marcas japonesas");
  assertEquals(o[1].respuesta, "Tenemos stock de repuestos en todas las agencias.");
  assertEquals(objecionesParecidas(o, "y si se daña, hay repuestos?")[0].objecion, "¿Y los repuestos?");
  assertEquals(objecionesParecidas(o, "pero es china?")[0].objecion.startsWith("Es marca china"), true);
  assertEquals(objecionesParecidas(o, "zzz").length, 3);
  assertEquals(parsearObjeciones("").length, 0);
});

Deno.test("objeciones: por marca; vacio si no tiene el campo", async () => {
  const data = [{ id: 7, nombre: "LYNK & CO", codigo: "LAT", objeciones: textoObjeciones }, { id: 2, nombre: "SINOTRUK AUTOS", codigo: "SAT" }];
  const { f } = bdcFalso({ "oauth/token": token, botwa_marcas: { status: 200, body: { status: "success", data } } });
  const b = nuevo(f);
  const r = await b.objeciones(7, "repuestos");
  assertEquals(r.tipo, "ok");
  assertEquals((r.data as { total: number }).total, 3);
  assertEquals((await b.objeciones(2)).tipo, "vacio");
  assertEquals((await b.objeciones(99)).tipo, "negocio");
});

Deno.test("foto de agencia: JPG por el optimizador a 1080 px", () => {
  assertEquals(
    fotoAgencia("https://vehicentro.com/_next/image?\nurl=https%3A%2F%2Fvehicentrocdn.com%2Fimages%2Fhome%2Ft.webp&w=\n1920&q=75"),
    "https://vehicentro.com/_next/image?url=https%3A%2F%2Fvehicentrocdn.com%2Fimages%2Fhome%2Ft.webp&w=1080&q=75",
  );
  assertEquals(
    fotoAgencia("https://vehicentrocdn.com/images/home/t.webp"),
    "https://vehicentro.com/_next/image?url=https%3A%2F%2Fvehicentrocdn.com%2Fimages%2Fhome%2Ft.webp&w=1080&q=75",
  );
  assertEquals(fotoAgencia("https://vehicentrocdn.com/a.jpg"), "https://vehicentrocdn.com/a.jpg");
  assertEquals(fotoAgencia(undefined), null);
});

// Buró (doc 07/12, sección 6).
const modeloRow = { status: 200, body: { status: "success", data: [{ id_modelo: 82, nombre_modelo: "U70 PRO", precio_venta: 24600 }] } };
function conBuro(rutas: Record<string, Resp | Resp[]>, enviarAsesor = true) {
  const enviados: Record<string, string> = {};
  const { f, llamadas } = bdcFalso(rutas);
  const espia: typeof fetch = (u, i) => {
    const k = String(u).includes("save-request") ? "buro" : String(u).includes("botwa/") ? "lead" : "";
    if (k) enviados[k] = String(i?.body ?? "");
    return f(u, i);
  };
  _resetToken();
  const b = new Bdc({
    baseUrl: "https://x", clientId: "a", clientSecret: "b", idConexion: "TESTCLARO", enviarAsesor, fetch: espia, timeoutMs: 1000,
    buro: { habilitado: true, url: "https://buro/save-request", authValue: "Bearer k" },
  });
  return { b, enviados, llamadas };
}
const leadBuro = { id_marca: 3, celular: "0991234567", cedula: "1700000001", nombres: "Ana", id_modelo: 82, id_agencia: 2, ciudad: "QUITO", entrada: "$5.000" };

Deno.test("buró: score ≥ 400 manda so_id/score/recommendation y el asesor", async () => {
  const { b, enviados } = conBuro({
    "oauth/token": token, botwa_modelos: modeloRow, botwa_asesores: { status: 200, body: { status: "success", data: [asesorRow] } },
    "save-request": { status: 200, body: { so_id: 203324, score: "948", recommendation: "PRE APROBADO", status: "success" } },
    "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "1" } },
  });
  const r = await b.lead(leadBuro);
  const q = JSON.parse(enviados.buro);
  assertEquals([q.model, q.price, q.initial, q.nationalID, q.brand, q.dealership, q.origin], ["U70 PRO", 24600, 5000, "1700000001", "Sinotruk", "cct", "frombutton"]);
  const l = JSON.parse(enviados.lead);
  assertEquals([l.so_id, l.score, l.recommendation, l.id_asesor], ["203324", "948", "PRE APROBADO", "1"]);
  assertEquals(r.data?.asesor?.nombre, "A. B.");
  assertEquals(r.data?.buro?.score_bajo, false);
});

Deno.test("buró: score < 400 registra sin agencia ni asesor y no presenta asesor", async () => {
  const { b, enviados } = conBuro({
    "oauth/token": token, botwa_modelos: modeloRow, botwa_asesores: { status: 200, body: { status: "success", data: [asesorRow] } },
    "save-request": { status: 200, body: { so_id: 5, score: "350", recommendation: "NEGADO", status: "success" } },
    "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "2" } },
  });
  const r = await b.lead(leadBuro);
  const l = JSON.parse(enviados.lead);
  assertEquals([l.id_asesor, l.id_agencias, l.score], [undefined, undefined, "350"]);
  assertEquals(r.tipo, "ok");
  assertEquals(r.data?.asesor, null);
  assertEquals(r.data?.buro?.score_bajo, true);
});

Deno.test("buró: respuesta sin score (error o cédula no reconocida) registra sin agencia ni asesor", async () => {
  const { b, enviados } = conBuro({
    "oauth/token": token, botwa_modelos: modeloRow, botwa_asesores: { status: 200, body: { status: "success", data: [asesorRow] } },
    "save-request": { status: 200, body: { status: "error" } },
    "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "4" } },
  });
  const r = await b.lead(leadBuro);
  const l = JSON.parse(enviados.lead);
  assertEquals([l.id_asesor, l.id_agencias, l.score], [undefined, undefined, null]);
  assertEquals(r.data?.asesor, null);
  assertEquals(r.data?.buro?.score_bajo, true);
});

Deno.test("buró: si falla, el lead sigue como antes sin datos del buró", async () => {
  const { b, enviados } = conBuro({
    "oauth/token": token, botwa_modelos: modeloRow, botwa_asesores: { status: 200, body: { status: "success", data: [asesorRow] } },
    "save-request": "red",
    "botwa/TESTCLARO": { status: 201, body: { resultado: "OK", id_prospecto: "3" } },
  });
  const r = await b.lead(leadBuro);
  const l = JSON.parse(enviados.lead);
  assertEquals([l.so_id, l.id_asesor], [undefined, "1"]);
  assertEquals(r.data?.asesor?.nombre, "A. B.");
  assertEquals(r.data?.buro, null);
});

Deno.test("buró: sin cédula o apagado no se consulta", async () => {
  const { b, llamadas } = conBuro({ "oauth/token": token, botwa_modelos: modeloRow, "save-request": { status: 200, body: {} }, "botwa/TESTCLARO": { status: 201 } });
  await b.lead({ ...leadBuro, cedula: "" });
  assertEquals(llamadas.some((x) => x === "save-request"), false);
  const { f, llamadas: ll } = bdcFalso({ "oauth/token": token, "save-request": { status: 200, body: {} }, "botwa/TESTCLARO": { status: 201 } });
  await nuevo(f).lead(leadBuro);
  assertEquals(ll.some((x) => x === "save-request"), false);
});

Deno.test("entrada escrita → número", () => {
  assertEquals([montoEntrada("5000"), montoEntrada("$5.000"), montoEntrada("5,000"), montoEntrada("10 mil"), montoEntrada("no sé"), montoEntrada("")], [5000, 5000, 5000, 10000, 0, 0]);
});
