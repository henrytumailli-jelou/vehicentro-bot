# «Derivar a Asesor» con el asesor del BDC (T011)

El BDC devuelve el **correo** del asesor (4.4/4.5). PMA asigna por **operatorId**, y el nodo
CONNECT solo acepta un id fijo. Por eso el flujo usa dos servicios de la API de Jelou (Basic con
`{{$company.clientId}}:{{$company.clientSecret}}`, compartidos en #only-implementation; no están
en la documentación pública):

1. `GET https://api.jelou.ai/v2/operators?search=<correo>&searchBy=email` → id del operador (activo).
2. `POST https://api.jelou.ai/v1/bots/{botId}/conversations/start` con `{userId, operatorId}` → asigna.

Sin correo, sin operador activo, o si la asignación responde `OPERATORS_NOT_IN_SCHEDULER` /
`OPERATOR_NOT_FOUND` o falla → CONNECT a la cola general de PMA.

`generar_derivar.py` arma el flujo sobre la versión base (solo el aviso):
```
cd projects/dev-vehicentro
git show faf3ca5~1:projects/dev-vehicentro/workflows/derivar-a-asesor.whatsapp.json > workflows/derivar-a-asesor.whatsapp.json
python ../../scripts/pma-operadores/generar_derivar.py
jelou workflow validate workflows/derivar-a-asesor.whatsapp.json --fix --profile dev-vehicentro
```
Verificado el 30/11 con el tester: la búsqueda por correo devuelve el operador con su id.
