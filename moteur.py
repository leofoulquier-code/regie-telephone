# Moteur de Régie sur le téléphone (Pyodide) : le MÊME code Python que sur le PC, sur une copie de la base.
# - la base vient de la sauvegarde écrite par le PC dans le drive (Régie (système)/Sauvegardes/regie.db) ;
# - les modifications faites sur le téléphone (pas encore appliquées par le PC) y sont rejouées ;
# - telephone.construire() donne à la page exactement les mêmes chiffres que le PC.
# Ce qui ne peut pas tourner dans un navigateur (fenêtre, IA locale, OCR, requêtes réseau) est remplacé par des modules vides.
import json
import os
import sys
import threading
import types

os.environ["REGIE_HOME"] = "/home/regie"
os.makedirs("/home/regie", exist_ok=True)
os.makedirs("/home/stock", exist_ok=True)
sys.path.insert(0, "/regie")


class _Vide:
    """Remplace n'importe quel objet d'une bibliothèque absente (PDF, OCR…)."""
    def __init__(self, *a, **k):
        pass

    def __call__(self, *a, **k):
        return _Vide()

    def __getattr__(self, nom):
        return _Vide()


def _module_vide(nom):
    m = types.ModuleType(nom)
    m.__getattr__ = lambda attr: _Vide
    m.__path__ = []
    sys.modules[nom] = m
    return m


for _nom in ("reportlab", "reportlab.lib", "reportlab.lib.colors", "reportlab.lib.pagesizes", "reportlab.lib.styles",
             "reportlab.lib.units", "reportlab.platypus", "requests", "webview", "pdfplumber", "pypdfium2",
             "rapidocr_onnxruntime", "llama_cpp"):
    _module_vide(_nom)
sys.modules["reportlab.lib"].colors = sys.modules["reportlab.lib.colors"]
# valeurs utilisées dans des calculs au chargement des modules (largeurs de colonnes, format de page)
_u = sys.modules["reportlab.lib.units"]
_u.mm, _u.cm, _u.inch = 72 / 25.4, 72 / 2.54, 72.0
_p = sys.modules["reportlab.lib.pagesizes"]
_p.A4 = (595.27, 841.89)
_p.landscape = lambda t: (max(t), min(t))
_p.portrait = lambda t: (min(t), max(t))


class _FilSansFil:
    """Pas de fils dans un navigateur : les tâches de fond (sauvegarde, IA) ne sont pas lancées."""
    def __init__(self, *a, **k):
        self.daemon = True

    def start(self):
        pass

    def cancel(self):
        pass

    def join(self, *a):
        pass


threading.Thread = _FilSansFil
threading.Timer = _FilSansFil


BASE = "/home/regie/base.db"      # copie écrite par le PC (jamais modifiée)
TRAVAIL = "/home/regie/regie.db"  # base de travail, refaite à chaque calcul
KM = {}                           # distances données par la page : "départ|arrivée" -> km
MANQUANTS = []                    # distances demandées pendant le calcul et pas encore connues


def _remettre(params_tel):
    import shutil
    import db
    shutil.copyfile(BASE, TRAVAIL)
    db.DB_PATH = __import__("pathlib").Path(TRAVAIL)
    db.init()
    db.set_parametres({"dossier_stockage": "/home/stock", "configure": True, **(params_tel or {})})


def ouvrir(params_tel=None):
    """Charge Régie sur la base copiée dans /home/regie/base.db. Renvoie le module app."""
    _remettre(params_tel)
    import app
    import telephone
    app.sauvegarde_differee = lambda *a, **k: None
    app.sauvegarder_base = lambda *a, **k: None
    app.generer_rapports = lambda *a, **k: None

    def _km(depart, arrivee):   # aucune adresse ne part du téléphone : les km sont calculés par le PC
        cle = f"{depart}|{arrivee}"
        if cle in KM:
            return KM[cle]
        MANQUANTS.append([depart, arrivee])
        return None
    telephone._km = _km
    return app


def calculer(operations_json, km_json="{}", params_json="{}"):
    """Repart de la base du PC, rejoue les modifications du téléphone, renvoie les données de la page (JSON)."""
    import app
    import db
    import telephone
    _remettre(json.loads(params_json or "{}"))
    KM.clear()
    KM.update({k: float(v) for k, v in json.loads(km_json or "{}").items() if isinstance(v, (int, float))})
    MANQUANTS.clear()
    avant = dict(db.get_parametres().get("tel_ids") or {})
    ops = json.loads(operations_json or "[]")
    conflits = []
    if ops:
        _, conflits = telephone.appliquer_envoi(app.app, {"operations": ops})
    d = telephone.construire(app.app)
    apres = db.get_parametres().get("tel_ids") or {}
    # fiches créées sur le téléphone : numéro local -> identifiant provisoire (à garder dans les modifications envoyées)
    d["ids_locaux"] = {}
    for op in ops:
        tmp = op.get("id") if isinstance(op, dict) and op.get("op") == "creer" else None
        if isinstance(tmp, str) and tmp in apres and tmp not in avant:
            d["ids_locaux"].setdefault(op.get("table"), {})[str(apres[tmp])] = tmp
    d["conflits_locaux"] = conflits
    d["km_manquants"] = MANQUANTS[:20]
    d["moteur"] = True
    return json.dumps(d, ensure_ascii=False, default=str)
