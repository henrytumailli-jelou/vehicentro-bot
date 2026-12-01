// Lead «no gestionado» (HU-07 criterio 5): si el cliente eligió modelo y abandona, tras
// los recordatorios (~4 h) se registra el lead sin agencia ni asesor (lo asigna el BDC).
// El flujo llama a programarNoGestionado al elegir el modelo y a cancelarNoGestionado al
// registrar el lead. La cancelación es por `key` del diferido (cancelDefer({ key })), así
// que el flujo no necesita guardar el id. Sin dependencias del runtime para probarlo solo.

import type { Asesor, LeadEntrada, LeadSalida, Resultado } from "./bdc.ts";

// Subconjunto de ctx.jelou que se usa (el SDK lo provee en una función desplegada).
export interface Diferidor {
  schedule(args: {
    in: string;
    path: string;
    payload?: Record<string, unknown>;
    key?: string;
    subject?: string;
  }): Promise<{ id: string; scheduledAt?: string }>;
  cancelDefer(args: { key: string }): Promise<unknown>;
}

type Log = (msg: string, extra?: Record<string, unknown>) => void;

export const RUTA_NO_GESTIONADO = "/lead-no-gestionado";
export const NOTA_NO_GESTIONADO = "Lead no gestionado: el cliente abandonó la conversación.";
const MAX_NOTAS = 1000;

export interface NoGestionadoEntrada {
  id_marca: number;
  id_modelo: string | number;
  celular: string;
  cedula?: string;
  nombres?: string;
  notas?: string;
  clave: string;
}

// La clave del flujo (usuario+marca) se espacia para no chocar con otros diferidos.
export const claveDiferido = (clave: string) => `no-gestionado:${clave.trim()}`;

// Notas recibidas + marca de no gestionado; si no cabe, se recortan las recibidas.
export function notasNoGestionado(notas?: string | null): string {
  const previas = (notas ?? "").trim();
  if (!previas) return NOTA_NO_GESTIONADO;
  const sep = " | ";
  const cabe = MAX_NOTAS - sep.length - NOTA_NO_GESTIONADO.length;
  return previas.slice(0, cabe) + sep + NOTA_NO_GESTIONADO;
}

// Duración para schedule({ in }): minutos enteros, mínimo 1.
export const duracion = (minutos: number) => `${Math.max(1, Math.round(minutos))}m`;

// deno-lint-ignore no-explicit-any
const res = (tipo: Resultado["tipo"], data: any = null, mensaje?: string): Resultado<any> => ({
  ok: tipo === "ok" || tipo === "vacio",
  tipo,
  data,
  ...(mensaje ? { mensaje } : {}),
});

// Cancela por clave; cancelar algo inexistente no es error.
async function cancelar(d: Diferidor, key: string, log?: Log): Promise<number | null> {
  try {
    const r = (await d.cancelDefer({ key })) as { cancelled?: unknown[]; raced?: unknown[] } | undefined;
    const n = r?.cancelled?.length ?? 0;
    // raced: el diferido ya estaba ejecutándose; correrá igual.
    log?.("no_gestionado_cancelado", { cancelados: n, en_curso: r?.raced?.length ?? 0 });
    return n;
  } catch (e) {
    log?.("no_gestionado_cancelar_error", { error: String(e).slice(0, 160) });
    return null;
  }
}

export async function programarNoGestionado(
  d: Diferidor,
  e: NoGestionadoEntrada & { en_minutos?: number },
  log?: Log,
): Promise<Resultado<{ id_diferido: string; programado_para: string | null }>> {
  const key = claveDiferido(e.clave);
  // Reprogramar = cancelar el previo de la misma clave y volver a diferir.
  if ((await cancelar(d, key, log)) === null) {
    return res("indisponible", null, "no se pudo cancelar el diferido previo");
  }
  const { en_minutos, ...payload } = e;
  try {
    const r = await d.schedule({
      in: duracion(en_minutos ?? 240),
      path: RUTA_NO_GESTIONADO,
      payload: payload as unknown as Record<string, unknown>,
      key,
    });
    log?.("no_gestionado_programado", { id_marca: e.id_marca, en_minutos: en_minutos ?? 240 });
    return res("ok", { id_diferido: r.id, programado_para: r.scheduledAt ?? null });
  } catch (err) {
    log?.("no_gestionado_programar_error", { error: String(err).slice(0, 160) });
    return res("indisponible", null, "no se pudo programar el lead no gestionado");
  }
}

export async function cancelarNoGestionado(
  d: Diferidor,
  clave: string,
  log?: Log,
): Promise<Resultado<{ cancelados: number }>> {
  const n = await cancelar(d, claveDiferido(clave), log);
  return n === null ? res("indisponible", null, "no se pudo cancelar") : res("ok", { cancelados: n });
}

// Corre diferida: registra el lead sin agencia (ni asesor) con la nota de no gestionado.
// AP-35: antes consulta 4.5; si ya hay asesor, el lead entró (cancelación fallida o carrera)
// y no se envía otro. Si 4.5 no responde se registra igual: perder el lead es peor que un
// posible duplicado, que el BDC ve con el mismo celular y marca.
export async function leadNoGestionado(
  lead: (l: LeadEntrada) => Promise<Resultado<LeadSalida>>,
  e: NoGestionadoEntrada,
  log?: Log,
  existe?: (idMarca: number, celular: string, cedula?: string | null) => Promise<Resultado<Asesor | null>>,
): Promise<Resultado<LeadSalida>> {
  if (existe) {
    const v = await existe(e.id_marca, e.celular, e.cedula);
    if (v.tipo === "ok" && v.data) {
      log?.("lead_no_gestionado_omitido", { id_marca: e.id_marca, motivo: "ya_tiene_asesor" });
      return res("ok", { asesor: v.data, ya_registrado: true });
    }
    if (v.tipo !== "vacio") log?.("lead_no_gestionado_sin_verificar", { id_marca: e.id_marca, estado_4_5: v.tipo });
  }
  const r = await lead({
    id_marca: e.id_marca,
    id_modelo: e.id_modelo,
    celular: e.celular,
    cedula: e.cedula,
    nombres: e.nombres,
    notas: notasNoGestionado(e.notas),
  });
  log?.("lead_no_gestionado", { id_marca: e.id_marca, estado: r.tipo, ok: r.ok });
  return r;
}
