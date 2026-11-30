import json, random, string
A = string.ascii_letters + string.digits + '_-'
nid = lambda: ''.join(random.choice(A) for _ in range(21))
def load(f): return json.load(open('workflows/' + f, encoding='utf-8'))
def save(f, d): open('workflows/' + f, 'w', encoding='utf-8', newline='\n').write(json.dumps(d, ensure_ascii=False, indent=2) + '\n')
node = lambda d, i: next(n for n in d['nodes'] if n['id'] == i)

IDENT = 'Proceso Pendiente'
DEF = {'toolId': 6956, 'workflowId': 35444, 'version': '100',
       'outs': {'finalizado': ('Bm_Rvh-bBLt5gGpS8NLoi', 'success'), 'error': ('1A2UJmlG7-zqAOyLVSCKd', 'failed'),
                'error_api': ('aKw0UgmWVT0gZ3AqirfR8', 'failed'), 'error_carga_datum': ('r3uyp02PDdqiZzVKs6R0K', 'failed'),
                'error_carga_template': ('wEpzwv8EBVBy71KsIHxM4', 'failed')}}
CAN = {'toolId': 6998, 'workflowId': 35972, 'version': '19',
       'outs': {'cancelado': ('TNBCowBThy8Ag1o76l7pF', 'success'), 'sin_recordatorio': ('m8J4voSm0L-UdrSkQYWTi', 'success'),
                'error': ('1ApdlrL6wK7-vuX06Qf8L', 'failed'), 'error_api': ('4F-8sBeJyKSc2QlNv0uBe', 'failed')}}

def tool(t, title, inputs, var, x, y):
    return {'id': nid(), 'title': title, 'type': 'TOOL', 'position': [x, y],
            'configuration': {'title': title, 'toolId': t['toolId'], 'version': t['version'], 'variable': var,
                              'toolData': {'toolId': t['toolId'], 'toolName': title, 'workflowId': t['workflowId']},
                              'input': inputs}}

def todas(d, src, t, target):
    for _, (oid, kind) in t['outs'].items():
        d['edges'].append({'id': nid(), 'sourceId': src, 'targetId': target, 'branch': f'output:{oid}:{kind}'})

def cancelar_despues(d, msg_id, title):
    """Mensaje final → Cancelar recordatorios (fin del flujo)."""
    x, y = node(d, msg_id)['position']
    c = tool(CAN, title, {'identificador_recordatorios': IDENT}, 'recCancelResult', x + 350, y)
    d['nodes'].append(c)
    d['edges'].append({'id': nid(), 'sourceId': msg_id, 'targetId': c['id'], 'branch': 'default'})
    return c

# ---------------- Ventas: programar al entrar; cancelar en la despedida ----------------
v = load('ventas.whatsapp.json')
INIT, AG = 'd4w-mjoBxpvL7L7wii7kG', 'cVZbg6GCEAINPmb9tnxx1'
x, y = node(v, INIT)['position']
prep = {'id': nid(), 'title': 'Preparar recordatorios', 'type': 'CODE', 'position': [x + 300, y + 250],
        'configuration': {'title': 'Preparar recordatorios', 'memoryVersion': 'v2', 'content': r"""// T012 (HU-07): 4 recordatorios cada 1 h, solo de 08:00 a 20:00 (Ecuador), con las plantillas vh_recordatorio_1..4.
const limpio = (s) => String(s || '').replace(/["\\\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
const vehiculo = limpio($memory.get('modelo_nombre', '')) || limpio($memory.get('marca_nombre_ventas', ''))
  || limpio($memory.get('consulta_vehiculo', '')) || 'vehículo de su interés';
const config = {};
[1, 2, 3, 4].forEach((n) => {
  config[String(n)] = { tiempoEnMinutos: 60, permitirHsm: true, nombrePlantilla: `vh_recordatorio_${n}`, parametrosPlantilla: [vehiculo.slice(0, 60)] };
});
const horario = {};
for (let dia = 0; dia <= 6; dia++) horario[String(dia)] = ['8-20'];
$memory.set('rec_config', JSON.stringify(config));
$memory.set('rec_horarios', JSON.stringify(horario));"""}}
can = tool(CAN, 'Cancelar recordatorios previos', {'identificador_recordatorios': IDENT}, 'recCancelResult', x + 600, y + 250)
dfn = tool(DEF, 'Programar recordatorios', {'identificador_recordatorios': IDENT, 'configuracion': '{{$memory.rec_config}}',
            'horarios_permitidos': '{{$memory.rec_horarios}}', 'zona_horaria': 'America/Guayaquil'}, 'recDefinirResult', x + 900, y + 250)
v['nodes'] += [prep, can, dfn]
n = 0
for e in v['edges']:
    if e['sourceId'] == INIT and e['targetId'] == AG:
        e['targetId'] = prep['id']; n += 1
assert n == 2, n
v['edges'] += [{'id': nid(), 'sourceId': prep['id'], 'targetId': can['id'], 'branch': 'success'},
               {'id': nid(), 'sourceId': prep['id'], 'targetId': AG, 'branch': 'failed'}]
todas(v, can['id'], CAN, dfn['id'])
todas(v, dfn['id'], DEF, AG)
cancelar_despues(v, 'qn_3IG9XZ_QEiLRaZ6Oj4', 'Cancelar recordatorios (despedida)')
save('ventas.whatsapp.json', v)

# ---------------- Bienvenida: cancelar en la despedida ----------------
b = load('bienvenida-y-enrutamiento.whatsapp.json')
cancelar_despues(b, 'D9qwFXNNe1Q_aCVfoFtsP', 'Cancelar recordatorios (despedida)')
save('bienvenida-y-enrutamiento.whatsapp.json', b)

# ---------------- Derivar a Asesor: cancelar antes del aviso (lead registrado o derivación) ----------------
d = load('derivar-a-asesor.whatsapp.json')
START = next(n['id'] for n in d['nodes'] if n['type'] == 'START')
AVISO = 'uiVCn4SHOBcsWzlfr-coK'
x, y = node(d, AVISO)['position']
c = tool(CAN, 'Cancelar recordatorios', {'identificador_recordatorios': IDENT}, 'recCancelResult', x - 200, y + 250)
d['nodes'].append(c)
for e in d['edges']:
    if e['sourceId'] == START and e['targetId'] == AVISO: e['targetId'] = c['id']
todas(d, c['id'], CAN, AVISO)
save('derivar-a-asesor.whatsapp.json', d)
print('ok')
