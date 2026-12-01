# Vehicentro · Dónde quedamos (para continuar el trabajo)

Actualizado: 2026-12-01 · Personas por rol o iniciales (regla 5). El detalle de cada punto está en los archivos enlazados; este documento es el mapa.

## 1. El proyecto en una línea
Bot de WhatsApp para Vehicentro (company **13744** «EC-02-113-01 Vehicentro»), Fase 1: bienvenida y enrutamiento por marca, catálogo (Jelou Shop) y agencias, registro del lead en el BDC del cliente y asignación al teleasesor en PMA. Va por **partner** (Claro).

## 2. Dónde se ve y se prueba
| Qué | Dónde |
|---|---|
| Company | **EC-02-113-01 Vehicentro** (13744). Ojo: el **proyecto de producción se llama igual** que la company y **no se toca hasta F8** |
| Proyecto de construcción | **DEV Vehicentro** (`01KYX1WCS2GBQXT355BK6ZHVMD`) → skills «Bienvenida y Enrutamiento» (default), «Ventas», «Derivar a Asesor» |
| Probar | Por WhatsApp en el canal **DEV Vehicentro** (el número de prueba tiene que estar agregado como tester), o el tester del CLI sobre el borrador |
| Function | `veh-bdc` (Functions de la organización) |
| Datos | Databases v2 `veh-fase1`: `consentimientos`, `usuarios`, `viajes`, `leads` |
| Catálogo | Jelou Shop de la company: 10 productos `VEH-*` |
| CLI | Perfil con la company 13744 (en la máquina de quien retoma: `vehicentro`; antes `dev-vehicentro`). Todo comando con `--profile` |

## 3. Estado actual
- **Fase: F5 (construcción), lista para la puerta salvo los bloqueos de abajo.** Puertas F0–F4 aprobadas el 16/11 (TL D. B.; PM J. C.). F3 reabierta por D-30 (ratifica el TL en la puerta de F5).
- **Hecho (al 01/12):** T001–T015, T026, T027; acuerdos de la minuta 24/11 (D-40 a D-45). DEV publicado y probado por WhatsApp: consentimiento sin botones (D-41, aprobado por el TL), cotización contado/crédito, asesor completo, camiones por segmento, ficha, recordatorios cada 60 min (sin HSM), lead no gestionado a las 4 h (veh-bdc desplegado), asignación por API de PMA con cola general.
- **Pre-auditoría F5 (01/12):** 0 críticos/altos en flujos activos. **Bloquean la puerta:** H-23 (AP-34: `viajes` se guarda antes del consentimiento, crítico, sin excepción), H-24 (AP-35: el lead no gestionado no consulta 4.5 antes de enviar), H-25 (AP-36: conector de IA activo en `veh-fase1`, registrar riesgo). No bloquea: H-28 (lint con 2 críticos en tools sin uso).
- **Matriz QA (01/12):** 72 casos · 30 PASS · 19 PARCIAL · **1 FAIL** (QA-06-04: agencias sin horario, H-26) · 22 NO PROBADO (contingencia, audios, ventana de recordatorios, límites del agente). Cobertura: los 37 pasos del SOW + 3 P0 tienen nodo construido.
- **Para el TL (H-27):** (a) ventana de recordatorios 8–20 vs. spec 8–21; (b) sin recordatorios si abandona en Bienvenida; (c) si 4.5 falla se sigue a Ventas y no a P20. Arreglar el bot o actualizar la spec (v0.5 con D-39..D-45).
- **Cliente (01/12):** pruebas asistidas 02–03/12 con 4 personas de Vehicentro (horario por confirmar; borrador de correo con agenda y celulares pendiente de enviar). Camiones solo para pruebas. Avisar al cliente: los 6 asesores que devolvió el BDC en pruebas no están creados en PMA (C-06).
- **Ojo en pruebas:** no llegar hasta la asignación con el número del implementador (cae en la cola de PMA). Para probar, terminar con «no me interesa» antes de Derivar.
- **Fechas comprometidas con el cliente (correo 05/11):** pruebas asistidas 02–03/12 · producción 08/12. Seguimiento con el cliente los martes 11:00–11:30.
- **Repo:** `main` = espejo de DEV + `functions/veh-bdc` + `scripts/` (shop-catalogo, pma-operadores, recordatorios); `vehicentro-sow-hu` = docs y estado.

## 4. Decisiones vigentes (detalle en `docs/00-cliente/decisiones.md`)
| # | Decisión |
|---|---|
| D-12 / D-42 | Marcas: KEYTON, LYNK & CO, SINOTRUK AUTOS, SINOTRUK CAMIONETAS + SINOTRUK CAMIONES (por segmento, lista interactiva) |
| D-13 | `id_conexion` = TESTCLARO hasta tener los de producción por marca |
| **D-40** | Forma de pago, entrada y plazo se preguntan y van en `notas` del lead (reemplaza D-14/D-15) |
| D-16 / D-45 | Recordatorios cada 1 h, máximo 4, dentro de 24 h · sin HSM (solo dentro de la ventana) |
| D-17 / D-18 | Horario del contact center lo maneja PMA; retención indefinida (riesgo LOPDP, para el TL) |
| D-25 | Un solo asistente para todas las marcas |
| **D-28** | Asesor por **4.4 antes del lead**; `id_agencias`/`id_asesor` solo en producción |
| D-29 | Cerrada por T011: Derivar asigna al teleasesor por la API de Jelou (correo → operador) y si no, cola general |
| D-31 | Un solo link para términos y política (`vehicentro.com/politicaprivacidad`), versión v1 |
| **D-41** | Consentimiento sin botones: aviso informativo, aceptación al continuar, `no_acepto` si rechaza (aprobado por el TL 01/12) |
| D-32 | `id_conexion` de producción = `codigo` de `botwa_marcas` por marca |
| D-34 / D-35 | Pruebas de lead con `id_agencias`/`id_asesor` en null · catálogo sincronizado una vez al día |
| D-43 / D-44 | Tono y textos de la minuta 24/11 · ficha técnica en el Shop y URL del BDC tal cual llega |
| **D-30** | Catálogo en **Jelou Shop** cargado desde 4.2 y carrusel del Shop (MCP) |

## 5. Pendientes y riesgos abiertos
| Id | Qué | Quién |
|---|---|---|
| H-23 | AP-34: `viajes` solo después de la aceptación — corregido y publicado 01/12; falta verificar por WhatsApp | Implementador |
| H-24 | AP-35: `leadNoGestionado` consulta 4.5 antes de enviar — corregido y desplegado 01/12 | — |
| H-26 | QA-06-04: horario de la agencia — corregido y publicado 01/12; falta verificar por WhatsApp | Implementador |
| H-25 | AP-36: conector de IA activo en `veh-fase1` — riesgo aceptado 01/12 (no se puede desactivar) | — |
| H-27 | Spec vs. construcción: (a) ventana 8–20 se queda (decidido); (c) F1:P7 → P20 corregido 01/12; (b) sin recordatorios si abandona en Bienvenida: desvío aceptado; spec v0.5 | TL / implementador |
| H-28 | Tools sin uso (8420, 8423) con excepción en `.jelou-lint-ignore` (lint alto = 0); retirarlas antes de F8 | Implementador |
| H-29 | Botón «Ver marcas» como opción única y mensajes perdidos — corregido y verificado 01/12; vigilar mensajes perdidos en la UAT | Implementador |
| H-08 | Menú de intención armado por la IA (H-20 del botón cortado ya corregido) | TL |
| C-06 / V-03 | Teleasesores del BDC creados en PMA con el mismo correo (hoy ninguno de los 6 devueltos) | Cliente |
| C-07 | Características de KEYTON (prometidas para el 19/11, sin confirmar) | Cliente |
| C-02 | `id_conexion` de producción por marca (antes de F8) | Cliente |
| V-06 | Origen desde un anuncio real de Meta; TikTok sin documentación | Cliente / implementador |
| QA | 22 casos NO PROBADO y 19 PARCIAL de la matriz (cubrir en las pruebas 02–03/12) | Implementador |
| F8 | Plantillas en el bot de producción, `BDC_CONEXION_POR_MARCA` con 5 marcas, `BDC_ENVIAR_ASESOR`, forma de promover DEV → producción | TL / implementador |
| — | Esfuerzo 90 SP / 360 h contra 126 h del cronograma; go-live del 08/12 en riesgo | PM |

**Siguiente paso:** visto bueno del TL para la puerta F5 (pedido 01/12) y pasar a F6 con la UAT del 02–03/12. registrar H-25; mandar al TL la decisión de H-27 y pedir la puerta F5 (o una excepción registrada para las pruebas del 02–03/12).

## 6. Dónde está cada cosa
| Archivo | Para qué |
|---|---|
| `.jelou-impl/estado.json` | Estado completo: fase, hallazgos, insumos, decisiones, puntos, historial |
| `docs/00-cliente/decisiones.md` | Decisiones D-01..D-45 |
| `docs/04-implementacion/00-prekickoff/BRIEF.md` | Brief de trabajo v1.3 |
| `docs/04-implementacion/01-sow/` | `sow.json` v1.3 (anonimizado) + paquete v1.3 |
| `docs/04-implementacion/02-apis/` | Revisión de las APIs + colección Postman |
| `docs/04-implementacion/02-spec/spec.md` | Spec funcional v0.4 |
| `docs/04-implementacion/03-plan/plan.md` | Plan técnico v0.2 |
| `docs/04-implementacion/04-tareas/tareas.md` | Tareas T001–T027 con SP y espejo de ClickUp |
| `docs/04-implementacion/05-construccion/construccion.md` | Diseño de construcción, pruebas y bitácora |
| `docs/04-implementacion/06-qa/matriz.md` | Matriz de QA (72 casos con estado al 01/12) |

## 7. Cómo retomar
- Login: `! jelou login --profile vehicentro` (company 13744) y `jelou update` (se trabaja con 4.29.0).
- `main` en un worktree aparte para el bot; esta rama para los docs.
- Cerrar cada sesión con el barrido de datos personales y push a `vehicentro-sow-hu`.
