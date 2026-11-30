import json, random, string, subprocess, sys as _sys
A = string.ascii_letters + string.digits + '_-'
nid = lambda: ''.join(random.choice(A) for _ in range(21))
_r = subprocess.run(['jelou','databases','records','query','veh-fase1-kopsfv','operadores_pma','--limit','500','--profile','dev-vehicentro','--agent'],
                    capture_output=True, text=True, encoding='utf-8', shell=_sys.platform == 'win32')
_d = json.loads(_r.stdout)['data']; OPS = sorted({int(r['operator_id']) for r in (_d.get('items') or _d.get('records') or [])})
assert OPS, 'operadores_pma vacía'
p = 'workflows/derivar-a-asesor.whatsapp.json'
d = json.load(open(p, encoding='utf-8'))
START = '1I4mdHvHXzc__BD9spKq8'; AVISO = 'uiVCn4SHOBcsWzlfr-coK'
d['workflowDescription'] = ('Deriva la conversación a PMA: al teleasesor del BDC (correo → operatorId en Datum operadores_pma) '
                            'y, si no está en PMA o falla, a la cola general (T011, RF-007)')
aviso = next(n for n in d['nodes'] if n['id'] == AVISO)
aviso['title'] = 'Aviso de derivación'

CORREO, HAY, BUSCAR, LEER, ENPMA, COLA, REG, FIN = (nid() for _ in range(8))
x0, y0 = 1206, 338
datum = {
    'url': 'https://veh-fase1-kopsfv.jelou.cloud/api/collections/operadores_pma/records',
    'body': {'type': 'no-content', 'content': None, 'enabled': False},
    'title': 'Buscar operador (Datum)', 'method': 'GET', 'output': 'operadorResp',
    'headers': [{'id': 'h_key', 'key': 'x-api-key', 'value': '{{$secret.DATUM_APIKEY_VEH_FASE1}}', 'enabled': True},
                {'id': 'h_ct', 'key': 'Content-Type', 'value': 'application/json', 'enabled': True}],
    'settings': {'timeout': 15000, 'sslCertificate': True},
    'isDatumV2': True, 'databaseId': '01m7kg6p28j110cck0hy58qjee',
    'parameters': [{'id': 'p_page', 'key': 'page', 'value': '1', 'enabled': True},
                   {'id': 'p_per', 'key': 'perPage', 'value': '1', 'enabled': True},
                   {'id': 'p_filter', 'key': 'filter', 'value': 'correo="{{$memory.asesor_correo_pma}}"', 'enabled': True}],
    'databaseUrl': 'https://veh-fase1-kopsfv.jelou.cloud', 'databaseName': 'veh-fase1', 'databaseSlug': 'veh-fase1-kopsfv',
    'authentication': {'type': 'no-auth', 'enabled': False},
    'datumV2Operation': 'list_records', 'datumV2Collection': 'operadores_pma',
    'datumV2KnownFields': [{'name': 'correo', 'type': 'text', 'required': True},
                           {'name': 'operator_id', 'type': 'number', 'required': True},
                           {'name': 'nombre', 'type': 'text', 'required': False}]}
d['nodes'] += [
    {'id': CORREO, 'title': 'Correo del asesor', 'type': 'CODE', 'position': [x0 + 350, y0],
     'configuration': {'title': 'Correo del asesor', 'memoryVersion': 'v2', 'content':
        "// T011: el correo sale de 4.4/4.5 (Ventas o Bienvenida); PMA asigna por operatorId.\n"
        "const correo = String($memory.get('asesor_correo', '') || '').trim().toLowerCase();\n"
        "$memory.set('asesor_correo_pma', /^[^\\s@\"]+@[^\\s@\"]+$/.test(correo) ? correo : '');\n"
        "$memory.set('operador_id', '');"}},
    {'id': HAY, 'title': '¿Hay correo del asesor?', 'type': 'CONDITIONAL', 'position': [x0 + 700, y0],
     'configuration': {'conditions': [{'id': 'c_correo', 'name': 'Con correo', 'terms': [
         {'id': 'c_correo_t', 'type': 'string', 'value1': '{{$memory.asesor_correo_pma}}', 'value2': '', 'operator': 'is_not_empty'}]}]}},
    {'id': BUSCAR, 'title': 'Buscar operador (Datum)', 'type': 'HTTP', 'position': [x0 + 1050, y0 - 150], 'configuration': datum},
    {'id': LEER, 'title': 'Leer operador', 'type': 'CODE', 'position': [x0 + 1400, y0 - 150],
     'configuration': {'title': 'Leer operador', 'memoryVersion': 'v2', 'content':
        "let id = '';\ntry {\n  const r = ($context.getHttpResponse('operadorResp').json().items || [])[0];\n"
        "  if (r && Number(r.operator_id) > 0) id = String(Math.trunc(Number(r.operator_id)));\n} catch (e) { id = ''; }\n"
        "$memory.set('operador_id', id);"}},
    {'id': COLA, 'title': 'Cola general de PMA', 'type': 'CONNECT', 'position': [x0 + 2450, y0 + 150],
     'configuration': {'title': 'Cola general de PMA', 'priority': 0,
                       'assignment': {'type': 'queue', 'by': 'general'}, 'createConversationNotAttendedOnFailure': True}},
    {'id': REG, 'title': 'Solicitud registrada', 'type': 'CHANNEL_MESSAGE', 'position': [x0 + 2800, y0 + 300],
     'configuration': {'messages': [{'id': nid(), 'type': 'text', 'text':
        'Registramos su solicitud. Un asesor de Vehicentro le escribirá por este chat en su horario de atención.'}]}},
]
E = lambda s, t, b: d['edges'].append({'id': nid(), 'sourceId': s, 'targetId': t, 'branch': b})
E(AVISO, CORREO, 'default')
E(CORREO, HAY, 'success'); E(CORREO, COLA, 'failed')
E(HAY, BUSCAR, 'condition:c_correo'); E(HAY, COLA, 'else')
E(BUSCAR, LEER, 'success'); E(BUSCAR, COLA, 'failed')
E(LEER, ENPMA, 'success'); E(LEER, COLA, 'failed')
# Un CONNECT por operador: el nodo exige operatorId numérico fijo (no acepta una variable).
d['nodes'].append({'id': ENPMA, 'title': 'Operador del asesor', 'type': 'CONDITIONAL', 'position': [x0 + 1750, y0 - 150],
    'configuration': {'conditions': [{'id': f'op_{o}', 'name': f'Operador {o}', 'terms': [
        {'id': f'op_{o}_t', 'type': 'string', 'value1': '{{$memory.operador_id}}', 'value2': str(o), 'operator': 'equal'}]} for o in OPS]}})
d['nodes'].append({'id': FIN, 'title': 'Derivación hecha', 'type': 'CODE', 'position': [x0 + 2800, y0 - 300],
    'configuration': {'title': 'Derivación hecha', 'memoryVersion': 'v2', 'content': "$memory.set('derivacion_pma', 'asignada');"}})
E(ENPMA, COLA, 'else')
FALLAS = ('output:OPERATOR_NOT_FOUND:failed', 'output:OPERATORS_NOT_IN_SCHEDULER:failed', 'output:UNKNOWN_ERROR:failed')
for i, o in enumerate(OPS):
    c = nid()
    d['nodes'].append({'id': c, 'title': f'Asignar al operador {o}', 'type': 'CONNECT', 'position': [x0 + 2100, y0 - 600 + i * 120],
        'configuration': {'title': f'Asignar al operador {o}', 'priority': 0, 'assignment': {'type': 'direct', 'by': 'operators'}, 'operatorId': o}})
    E(ENPMA, c, f'condition:op_{o}')
    E(c, FIN, 'output:JelouConnect:success')
    for f in FALLAS: E(c, COLA, f)
E(COLA, FIN, 'output:JelouConnect:success')
for f in FALLAS: E(COLA, REG, f)
open(p, 'w', encoding='utf-8', newline='\n').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
print('ok')
