"""Copia los operadores activos de PMA a Datum (veh-fase1 → operadores_pma) para T011.

El nodo CONNECT asigna por operatorId numérico y el BDC devuelve el correo del asesor:
«Derivar a Asesor» busca el correo en esta colección. Se vuelve a correr cada vez que
Vehicentro agrega o quita teleasesores en la bandeja.

Uso: python scripts/pma-operadores/sincronizar.py [--profile dev-vehicentro] [--dry-run]
No imprime correos ni nombres (regla 5): solo conteos.
"""
import argparse
import json
import subprocess
import sys

DB = "veh-fase1-kopsfv"
COL = "operadores_pma"


def jelou(args, profile):
    r = subprocess.run(["jelou", *args, "--profile", profile, "--agent"],
                       capture_output=True, text=True, encoding="utf-8", shell=sys.platform == "win32")
    d = json.loads(r.stdout or "{}")
    if not d.get("ok"):
        raise SystemExit(f"jelou {' '.join(args[:3])}: {json.dumps(d.get('error'))[:300]}")
    return d["data"]


def filas(data, *claves):
    if isinstance(data, list):
        return data
    for k in claves:
        if isinstance(data.get(k), list):
            return data[k]
    return []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default="dev-vehicentro")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    ops = filas(jelou(["connect", "operators", "list"], a.profile), "operators", "items")
    deseados = {str(o.get("email") or "").strip().lower(): o for o in ops if o.get("email")}
    actuales = {}
    for r in filas(jelou(["databases", "records", "query", DB, COL, "--limit", "500"], a.profile), "items", "records"):
        actuales[str(r.get("correo") or "").lower()] = r

    creados = actualizados = borrados = 0
    for correo, o in deseados.items():
        sets = ["--set", f"correo={correo}", "--set", f"operator_id={int(o['id'])}", "--set", f"nombre={o.get('name') or ''}"]
        r = actuales.get(correo)
        if r is None:
            creados += 1
            if not a.dry_run:
                jelou(["databases", "records", "create", DB, COL, *sets], a.profile)
        elif int(r.get("operator_id") or 0) != int(o["id"]):
            actualizados += 1
            if not a.dry_run:
                jelou(["databases", "records", "update", DB, COL, r["id"], *sets, "--yes"], a.profile)
    for correo, r in actuales.items():
        if correo not in deseados:
            borrados += 1
            if not a.dry_run:
                jelou(["databases", "records", "delete", DB, COL, r["id"], "--yes"], a.profile)

    print(json.dumps({"operadores_pma": len(deseados), "creados": creados, "actualizados": actualizados,
                      "borrados": borrados, "dry_run": a.dry_run}))


if __name__ == "__main__":
    main()
