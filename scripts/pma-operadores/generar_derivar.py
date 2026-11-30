"""Arma «Derivar a Asesor» (T011) sobre la versión base del workflow (solo el aviso).

El BDC devuelve el correo del asesor (4.4/4.5). PMA asigna por operatorId:
1. GET  api.jelou.ai/v2/operators?search=<correo>&searchBy=email  → id del operador
2. POST api.jelou.ai/v1/bots/{botId}/conversations/start {userId, operatorId} → asigna
Sin correo, sin operador activo o si la asignación no se confirma → CONNECT a la cola general.
Ambos servicios con Basic {{$company.clientId}}:{{$company.clientSecret}} (#only-implementation,
01/10 y 03/03; no están en la documentación pública).

Uso (desde projects/dev-vehicentro, con el workflow base en el archivo):
  git show faf3ca5~1:projects/dev-vehicentro/workflows/derivar-a-asesor.whatsapp.json > workflows/derivar-a-asesor.whatsapp.json
  python ../../scripts/pma-operadores/generar_derivar.py
"""
import json
import random
import string

A = string.ascii_letters + string.digits + '_-'
nid = lambda: ''.join(random.choice(A) for _ in range(21))
p = 'workflows/derivar-a-asesor.whatsapp.json'
d = json.load(open(p, encoding='utf-8'))
AVISO = 'uiVCn4SHOBcsWzlfr-coK'
assert len(d['nodes']) == 2, 'el archivo no es la versión base (START + aviso)'
d['workflowDescription'] = ('Deriva la conversación a PMA: al teleasesor del BDC (correo → operador por la API de Jelou) '
                            'y, si no está en PMA o no se confirma, a la cola general (T011, RF-007)')
next(n for n in d['nodes'] if n['id'] == AVISO)['title'] = 'Aviso de derivación'

AUTH = {'type': 'basic', 'enabled': True, 'username': '{{$company.clientId}}', 'password': '{{$company.clientSecret}}'}
CT = [{'id': 'h_ct', 'key': 'Content-Type', 'value': 'application/json', 'enabled': True}]
CORREO, HAY, BUSCAR, LEER, ENPMA, ASIGNAR, CONF, OK, COLA, REG, FIN, FINA = (nid() for _ in range(12))
x0, y0 = 1206, 338
code = lambda i, t, c, x, y: {'id': i, 'title': t, 'type': 'CODE', 'position': [x, y],
                              'configuration': {'title': t, 'memoryVersion': 'v2', 'content': c}}
cond = lambda i, t, cid, name, var, x, y: {'id': i, 'title': t, 'type': 'CONDITIONAL', 'position': [x, y],
    'configuration': {'conditions': [{'id': cid, 'name': name, 'terms': [
        {'id': cid + '_t', 'type': 'string', 'value1': var, 'value2': '', 'operator': 'is_not_empty'}]}]}}
d['nodes'] += [
    code(CORREO, 'Correo del asesor',
         "// T011: el correo sale de 4.4/4.5 (Ventas o Bienvenida).\n"
         "const correo = String($memory.get('asesor_correo', '') || '').trim().toLowerCase();\n"
         "$memory.set('asesor_correo_pma', /^[^\\s@\"]+@[^\\s@\"]+$/.test(correo) ? correo : '');\n"
         "$memory.set('operador_id', '');\n$memory.set('derivacion_pma', '');", x0 + 350, y0),
    cond(HAY, '¿Hay correo del asesor?', 'c_correo', 'Con correo', '{{$memory.asesor_correo_pma}}', x0 + 700, y0),
    {'id': BUSCAR, 'title': 'Buscar operador (PMA)', 'type': 'HTTP', 'position': [x0 + 1050, y0 - 200],
     'configuration': {'title': 'Buscar operador (PMA)', 'method': 'GET', 'url': 'https://api.jelou.ai/v2/operators',
        'output': 'operadorResp', 'headers': CT, 'authentication': AUTH,
        'parameters': [{'id': 'p_search', 'key': 'search', 'value': '{{$memory.asesor_correo_pma}}', 'enabled': True},
                       {'id': 'p_by', 'key': 'searchBy', 'value': 'email', 'enabled': True}],
        'body': {'type': 'no-content', 'content': None, 'enabled': False},
        'settings': {'timeout': 15000, 'sslCertificate': True}}},
    code(LEER, 'Leer operador',
         "// Solo un operador activo con el mismo correo exacto.\nlet id = '';\ntry {\n"
         "  const correo = $memory.get('asesor_correo_pma', '');\n"
         "  const o = ($context.getHttpResponse('operadorResp').json().data || [])\n"
         "    .find((x) => String(x.email || '').toLowerCase() === correo && Number(x.active) === 1);\n"
         "  if (o && Number(o.id) > 0) id = String(o.id);\n} catch (e) { id = ''; }\n"
         "$memory.set('operador_id', id);", x0 + 1400, y0 - 200),
    cond(ENPMA, '¿El asesor está en PMA?', 'c_op', 'Operador encontrado', '{{$memory.operador_id}}', x0 + 1750, y0 - 200),
    {'id': ASIGNAR, 'title': 'Asignar al asesor (PMA)', 'type': 'HTTP', 'position': [x0 + 2100, y0 - 400],
     'configuration': {'title': 'Asignar al asesor (PMA)', 'method': 'POST',
        'url': 'https://api.jelou.ai/v1/bots/{{$user.botId}}/conversations/start', 'output': 'asignacionResp',
        'headers': CT, 'authentication': AUTH,
        'body': {'type': 'application/json', 'enabled': True,
                 'content': '{"userId": "{{$user.id}}", "operatorId": "{{$memory.operador_id}}"}'},
        'settings': {'timeout': 20000, 'sslCertificate': True}}},
    code(CONF, '¿Asignación confirmada?',
         "// Fuera de horario (OPERATORS_NOT_IN_SCHEDULER) u operador no encontrado → cola general.\nlet ok = '';\ntry {\n"
         "  const j = $context.getHttpResponse('asignacionResp').json();\n"
         "  const tipo = String((j.data && j.data.type) || '');\n"
         "  if (!/NOT_IN_SCHEDULER|NOT_FOUND|ERROR/i.test(tipo) && (j.status === 1 || j.statusMessage === 'success')) ok = 'si';\n"
         "  $memory.set('asignacion_tipo', tipo);\n} catch (e) { ok = ''; }\n"
         "$memory.set('derivacion_pma', ok ? 'asesor' : '');", x0 + 2450, y0 - 400),
    cond(OK, '¿Quedó con el asesor?', 'c_ok', 'Asignada al asesor', '{{$memory.derivacion_pma}}', x0 + 2800, y0 - 400),
    code(FINA, 'Derivación al asesor', "$memory.set('derivacion_pma', 'asesor');", x0 + 3150, y0 - 550),
    {'id': COLA, 'title': 'Cola general de PMA', 'type': 'CONNECT', 'position': [x0 + 3150, y0 + 150],
     'configuration': {'title': 'Cola general de PMA', 'priority': 0,
                       'assignment': {'type': 'queue', 'by': 'general'}, 'createConversationNotAttendedOnFailure': True}},
    {'id': REG, 'title': 'Solicitud registrada', 'type': 'CHANNEL_MESSAGE', 'position': [x0 + 3500, y0 + 300],
     'configuration': {'messages': [{'id': nid(), 'type': 'text', 'text':
        'Registramos su solicitud. Un asesor de Vehicentro le escribirá por este chat en su horario de atención.'}]}},
    code(FIN, 'Derivación a la cola', "$memory.set('derivacion_pma', 'cola_general');", x0 + 3500, y0),
]
E = lambda s, t, b: d['edges'].append({'id': nid(), 'sourceId': s, 'targetId': t, 'branch': b})
E(AVISO, CORREO, 'default')
E(CORREO, HAY, 'success'); E(CORREO, COLA, 'failed')
E(HAY, BUSCAR, 'condition:c_correo'); E(HAY, COLA, 'else')
E(BUSCAR, LEER, 'success'); E(BUSCAR, COLA, 'failed')
E(LEER, ENPMA, 'success'); E(LEER, COLA, 'failed')
E(ENPMA, ASIGNAR, 'condition:c_op'); E(ENPMA, COLA, 'else')
E(ASIGNAR, CONF, 'success'); E(ASIGNAR, COLA, 'failed')
E(CONF, OK, 'success'); E(CONF, COLA, 'failed')
E(OK, FINA, 'condition:c_ok'); E(OK, COLA, 'else')
E(COLA, FIN, 'output:JelouConnect:success')
for f in ('output:OPERATOR_NOT_FOUND:failed', 'output:OPERATORS_NOT_IN_SCHEDULER:failed', 'output:UNKNOWN_ERROR:failed'):
    E(COLA, REG, f)
open(p, 'w', encoding='utf-8', newline='\n').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
print('ok')
