# Operadores de PMA para «Derivar a Asesor» (T011)

El BDC devuelve el **correo** del asesor (4.4/4.5) y el nodo CONNECT solo asigna por
**operatorId numérico fijo** (no acepta una variable). Por eso:

1. `sincronizar.py` copia los operadores activos de PMA (`jelou connect operators list`) a
   Datum `veh-fase1 → operadores_pma` (correo, operator_id, nombre). Solo imprime conteos.
2. «Derivar a Asesor» busca `asesor_correo` en esa colección y un CONDITIONAL lleva a un
   CONNECT por operador. Sin correo, sin operador o si el CONNECT falla → cola general de PMA.
3. `generar_derivar.py` arma ese flujo desde la versión base del workflow (un solo mensaje de
   aviso) con los operator_id que haya en Datum.

Cuando Vehicentro agregue o quite teleasesores:
```
python scripts/pma-operadores/sincronizar.py --profile dev-vehicentro
git checkout 3a1a09e -- projects/dev-vehicentro/workflows/derivar-a-asesor.whatsapp.json
cd projects/dev-vehicentro && python ../../scripts/pma-operadores/generar_derivar.py
jelou workflow validate workflows/derivar-a-asesor.whatsapp.json --fix --profile dev-vehicentro
jelou push --profile dev-vehicentro   # y el chequeo del push
```
