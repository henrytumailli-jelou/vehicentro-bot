import { assert, assertEquals } from "jsr:@std/assert@1";
import type { LeadEntrada } from "./bdc.ts";
import {
  cancelarNoGestionado,
  claveDiferido,
  type Diferidor,
  leadNoGestionado,
  NOTA_NO_GESTIONADO,
  notasNoGestionado,
  programarNoGestionado,
  RUTA_NO_GESTIONADO,
} from "./no_gestionado.ts";

// ctx.jelou simulado: registra el orden de las llamadas y guarda los diferidos por key.
function diferidorFalso(opc: { fallaCancelar?: boolean; fallaSchedule?: boolean } = {}) {
  const llamadas: string[] = [];
  const activos = new Map<string, { id: string; args: Record<string, unknown> }>();
  let n = 0;
  const d: Diferidor = {
    schedule(args) {
      llamadas.push("schedule");
      if (opc.fallaSchedule) return Promise.reject(new Error("quota_exceeded"));
      const id = `def_${++n}`;
      activos.set(args.key!, { id, args });
      return Promise.resolve({ id, scheduledAt: "2026-12-01T16:00:00Z" });
    },
    cancelDefer({ key }) {
      llamadas.push("cancel");
      if (opc.fallaCancelar) return Promise.reject(new Error("red"));
      const a = activos.get(key);
      activos.delete(key);
      return Promise.resolve({ dryRun: false, cancelled: a ? [a.id] : [], raced: [], failed: [] });
    },
  };
  return { d, llamadas, activos };
}

const base = { id_marca: 3, id_modelo: 82, celular: "0991234567", clave: "u1:3" };

Deno.test("no gestionado: notas recibidas + marca, máx. 1000", () => {
  assertEquals(notasNoGestionado(), NOTA_NO_GESTIONADO);
  assertEquals(notasNoGestionado("  "), NOTA_NO_GESTIONADO);
  assertEquals(notasNoGestionado("Modelo X"), `Modelo X | ${NOTA_NO_GESTIONADO}`);
  const largo = notasNoGestionado("x".repeat(2000));
  assertEquals(largo.length, 1000);
  assert(largo.endsWith(` | ${NOTA_NO_GESTIONADO}`));
});

Deno.test("programar: cancela antes por clave y difiere a 240 min con el mismo payload", async () => {
  const { d, llamadas, activos } = diferidorFalso();
  const r = await programarNoGestionado(d, { ...base, notas: "n" });
  assert(r.ok);
  assertEquals(r.tipo, "ok");
  assertEquals(r.data?.id_diferido, "def_1");
  assertEquals(llamadas, ["cancel", "schedule"]);
  const a = activos.get(claveDiferido("u1:3"))!.args;
  assertEquals(a.in, "240m");
  assertEquals(a.path, RUTA_NO_GESTIONADO);
  assertEquals(a.key, "no-gestionado:u1:3");
  // en_minutos no viaja en el payload; el resto sí.
  assertEquals(a.payload, { ...base, notas: "n" });
});

Deno.test("programar dos veces la misma clave deja un solo diferido", async () => {
  const { d, activos } = diferidorFalso();
  await programarNoGestionado(d, base);
  const r = await programarNoGestionado(d, { ...base, en_minutos: 30 });
  assertEquals(r.data?.id_diferido, "def_2");
  assertEquals(activos.size, 1);
  assertEquals(activos.get(claveDiferido("u1:3"))!.args.in, "30m");
});

Deno.test("programar: si falla cancelar o schedule → indisponible", async () => {
  const c = diferidorFalso({ fallaCancelar: true });
  const r1 = await programarNoGestionado(c.d, base);
  assertEquals(r1.tipo, "indisponible");
  assertEquals(c.llamadas, ["cancel"]);
  const s = diferidorFalso({ fallaSchedule: true });
  const r2 = await programarNoGestionado(s.d, base);
  assertEquals(r2.tipo, "indisponible");
  assert(!r2.ok);
});

Deno.test("cancelar: quita el diferido; sin diferido también ok", async () => {
  const { d, activos } = diferidorFalso();
  await programarNoGestionado(d, base);
  const r = await cancelarNoGestionado(d, "u1:3");
  assert(r.ok);
  assertEquals(r.data, { cancelados: 1 });
  assertEquals(activos.size, 0);
  const r2 = await cancelarNoGestionado(d, "u1:3");
  assert(r2.ok);
  assertEquals(r2.data, { cancelados: 0 });
  assertEquals((await cancelarNoGestionado(diferidorFalso({ fallaCancelar: true }).d, "u1:3")).tipo, "indisponible");
});

Deno.test("leadNoGestionado: lead sin agencia, con nota, y log sin datos personales", async () => {
  let recibido: LeadEntrada | null = null;
  const logs: [string, Record<string, unknown> | undefined][] = [];
  const r = await leadNoGestionado(
    (l) => {
      recibido = l;
      return Promise.resolve({ ok: true, tipo: "ok", data: { asesor: null, id_prospecto: "9" } });
    },
    { ...base, cedula: "1712345678", nombres: "N", notas: "Modelo X" },
    (m, e) => logs.push([m, e]),
  );
  assert(r.ok);
  const l = recibido as unknown as LeadEntrada;
  assertEquals(l.id_agencia, undefined);
  assertEquals(l.notas, `Modelo X | ${NOTA_NO_GESTIONADO}`);
  assertEquals(l.id_modelo, 82);
  assertEquals(logs, [["lead_no_gestionado", { id_marca: 3, estado: "ok", ok: true }]]);
});

Deno.test("leadNoGestionado (AP-35): si 4.5 ya devuelve asesor no envía el lead", async () => {
  let enviados = 0;
  const logs: string[] = [];
  const asesor = { id: "1", nombre: "A", correo: "a@x", celular: "", id_agencia: 9, agencia: "", direccion: "", horario: "" };
  const r = await leadNoGestionado(
    () => {
      enviados++;
      return Promise.resolve({ ok: true, tipo: "ok", data: { asesor: null } });
    },
    base,
    (m) => logs.push(m),
    () => Promise.resolve({ ok: true, tipo: "ok", data: asesor }),
  );
  assertEquals(enviados, 0);
  assert(r.ok);
  assertEquals(r.data?.ya_registrado, true);
  assertEquals(logs, ["lead_no_gestionado_omitido"]);
});

Deno.test("leadNoGestionado (AP-35): sin asesor en 4.5, o 4.5 caído, registra el lead", async () => {
  for (const tipo of ["vacio", "indisponible"] as const) {
    let enviados = 0;
    const logs: string[] = [];
    const r = await leadNoGestionado(
      () => {
        enviados++;
        return Promise.resolve({ ok: true, tipo: "ok", data: { asesor: null, id_prospecto: "9" } });
      },
      base,
      (m) => logs.push(m),
      () => Promise.resolve({ ok: tipo === "vacio", tipo, data: null }),
    );
    assertEquals(enviados, 1);
    assert(r.ok);
    assertEquals(logs, tipo === "vacio" ? ["lead_no_gestionado"] : ["lead_no_gestionado_sin_verificar", "lead_no_gestionado"]);
  }
});
