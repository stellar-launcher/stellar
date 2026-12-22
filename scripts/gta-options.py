#!/usr/bin/env python3
"""Makes src-tauri/gta_options.json: every setting the GTA VI builds offer, read from their own source code.

  python scripts/gta-options.py <folder with a clone of each build, named by its Stellar id>

Builds whose clone isn't there keep what the file already says about them.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src-tauri" / "gta_options.json"

def strip(t):
    out=[];i=0
    while i<len(t):
        if t[i]=='"':
            j=i+1
            while t[j]!='"': j+=2 if t[j]=='\\' else 1
            out.append(t[i:j+1]); i=j+1
        elif t.startswith('//',i): i=t.find('\n',i) if '\n' in t[i:] else len(t)
        elif t.startswith('/*',i): i=t.index('*/',i)+2
        else: out.append(t[i]); i+=1
    return ''.join(out)
def lit(s):
    b=re.sub(r'\\\r?\n\s*','',s[1:-1])
    return re.sub(r'\\(u\{([0-9a-fA-F]+)\}|.)',lambda m: chr(int(m[2],16)) if m[2] else {'n':'\n','t':'\t'}.get(m[1],m[1]),b)
def split(t,sep=','):
    out=[];d=0;cur='';i=0
    while i<len(t):
        c=t[i]
        if c=='"':
            j=i+1
            while t[j]!='"': j+=2 if t[j]=='\\' else 1
            cur+=t[i:j+1]; i=j+1; continue
        if c in '([{': d+=1
        if c in ')]}': d-=1
        if c==sep and d==0: out.append(cur.strip()); cur=''
        else: cur+=c
        i+=1
    if cur.strip(): out.append(cur.strip())
    return out
def close(t,i):
    d=0
    while True:
        c=t[i]
        if c=='"':
            i+=1
            while t[i]!='"': i+=2 if t[i]=='\\' else 1
        elif c in '([{': d+=1
        elif c in ')]}':
            d-=1
            if d==0: return i
        i+=1
def load(paths,name='SETTINGS'):
    t='\n'.join(strip(open(p,encoding='utf-8').read()) for p in paths)
    consts={m[1]:m.end() for m in re.finditer(r'(?:const|static) (\w+): *&(?:\'static )?\[(?:Choice|Setting)(?:; *\w+)?\] *= *&?(?=[\[a-z])',t)}
    strs={m[1]:m[2] for m in re.finditer(r'const (\w+): *&(?:\'static )?str *= *("(?:[^"\\]|\\.)*")',t,re.S)}
    fns={}
    for m in re.finditer(r'const fn (\w+)\(([^)]*)\) *-> *Setting *\{',t,re.S):
        fns[m[1]]=([a.split(':')[0].strip() for a in split(m[2])],t[m.end():close(t,m.end()-1)].strip())
    def val(e,env):
        e=e.strip()
        for _ in range(6):
            if e in env: e=env[e]
            elif e in strs: e=strs[e]
            else: break
        return e
    def choices(e,env):
        e=val(e,env).lstrip('&').strip()
        if e in consts: i=consts[e]; j=t.index('[',i); e=t[i:close(t,j)+1]
        e=re.sub(r'^&','',e).strip()
        m=re.match(r'(numbers|percentages)!\s*[\[(](.*)[\])]$',e,re.S)
        if m: return [x+('%' if m[1]=='percentages' else '') for x in split(m[2])]
        assert e.startswith('['),e[:80]
        o=[]
        for x in split(e[1:-1]):
            m=re.match(r'(?:c|choice|Choice::new)\(\s*("(?:[^"\\]|\\.)*")',x,re.S) or re.search(r'text: *("(?:[^"\\]|\\.)*")',x)
            o.append(lit(m[1]) if m else '?'+x)
        return o
    def one(e,env):
        e=e.strip()
        m=re.match(r'(?:\w+::)*(\w+)\s*\(',e)
        if m and m[1] in fns:
            ps,body=fns[m[1]]; a=split(e[m.end():close(e,m.end()-1)])
            return one(body,dict(zip(ps,[val(x,env) for x in a])))
        m=re.match(r'Setting\s*\{',e)
        if not m: return {'bad':e[:120]}
        f={}
        base={}
        for x in split(e[m.end():close(e,m.end()-1)]):
            if x.startswith('..'): base=one(x[2:],env); continue
            k,_,v=x.partition(':'); f[k.strip()]=val(v if _ else k,env)
        r=dict(base)
        if 'key' in f: r['key']=lit(f['key'])
        if 'label' in f: r['label']=lit(f['label'])
        if 'about' in f: r['about']=lit(f['about']) if f['about'].startswith('"') else '?'+f['about'][:60]
        if 'page' in f: r['page']=f['page'].split('::')[-1]
        if 'choices' in f: r['values']=choices(f['choices'],env)
        if 'when' in f: r['when']=re.sub(r'.*When::(\w+).*',r'\1',f['when'],flags=re.S)
        if 'env' in f: m2=re.search(r'"([^"]+)"',f['env']); r['env']=m2[1] if m2 else None
        if 'target' in f: r['target']=re.sub(r'\s+',' ',f['target'])[:60]
        return r
    i=consts[name]; res=[one(x,{}) for x in split(t[i+1:close(t,i)])]
    return res


# ---------------------------------------------------------------- how it reads in Stellar

KEEP = "DLSS DLAA FSR XESS NVIDIA AMD INTEL GPU CPU RAM VRAM FPS HDR HDR10 HUD UI PC PS5 RT RTX LED DPAD MFG MVFG NGX TAA LOD FOV GI AO BVH SSRO SSR VRS VR MSAA NR RR FG NIS CAS DLC GB MB KB MS ID IDS D3D12 NVAPI CVV USB HID SDR EV SER WASD API DXR LMB RMB DMA SMAA FXAA POM IME VSYNC".split()
NAMES = {"dualsense": "DualSense", "dittosr": "DittoSR", "xess": "XeSS", "vsync": "VSync", "playstation": "PlayStation", "xbox": "Xbox", "reflex": "Reflex", "windows": "Windows", "gamepad": "gamepad", "streamline": "Streamline", "renodx": "RenoDX", "renodrt": "RenoDRT", "nintendo": "Nintendo", "ids": "IDs"}


def words(t):
    """All caps or lower case to a normal sentence, with names and short forms kept."""
    t = re.sub(r"\s+", " ", t).strip()
    letters = [c for c in t if c.isalpha()]
    if t in ("ON", "OFF", "AUTO", "NONE", "FULL", "PART") or len(letters) > 3 and sum(c.isupper() for c in letters) > len(letters) * 0.75 and t.upper() not in KEEP:
        t = re.sub(r"([.] )([a-z])", lambda m: m[1] + m[2].upper(), t.lower())

    def fix(m):
        w = m[0]
        if w.upper() in KEEP and not w[0].islower() or w.lower() == w and w.upper() in KEEP and w not in ("ms", "id", "ids", "ser", "ev"):
            return w.upper().replace("XESS", "XeSS").replace("VSYNC", "VSync")
        return NAMES.get(w.lower(), w)

    t = re.sub(r"[A-Za-z][A-Za-z0-9]*", fix, t)
    t = re.sub(r"(\d) FPS", r"\1 fps", re.sub(r"\b[Ss]eries ([xs])\b", lambda m: "Series " + m[1].upper(), t))
    # What the builds call the title is the game to a player.
    t = re.sub(r"\b([Tt])he title(?='s|\b)", r"\1he game", t)
    t = re.sub(r"\bf(\d\d?)\b", r"F\1", t).replace("(OFF)", "(off)").replace("english", "English")
    return t[:1].upper() + t[1:]


def short(t):
    """The first sentence, without its full stop, never longer than a line or two."""
    t = words(re.sub(r"`|\\n", "", t))
    t = re.split(r"(?<=[a-z0-9)%\"])[.;](?:\s+(?=[A-Z(\"])|\s*$|(?<=;)\s)", t)[0].strip(" .")
    if len(t) > 150:
        cut = max(t.rfind(c, 60, 150) for c in (", ", ": ", " (", "; "))
        t = t[:cut] if cut > 60 else t[: t.rfind(" ", 0, 150)]
    if t.count("(") > t.count(")"):
        t = t[: t.rfind("(")].rstrip(" ,:")
    return t.rstrip(" ,:;.")


GROUPS = [
    ("controls", r"dualsense|^ds_|trigger|haptic|vibrat|mouse|keyboard|controls|prompts|sensitiv|invert|pad_|pads$|stick|wheel|_mnk$|kbm|lmb_|bindings|input|aim_(?!vign)|steer|cursor|capture|key_|melee|auto_center|driving|lightbar|touchpad|speaker|gyro|preset_controls"),
    ("camera", r"first_person|^fov|_fov|camera|third_person"),
    ("frames", r"upscal|dlss|fsr|xess|frame|^fg_|_fg$|framegen|mfg|reflex|latency|sharp|fps(?!_line)|pacing|sync|tearing|taa|scaling|ray_recon|^rr_|_nr|supersampl|jitter|movie_gate|dlaa|render_scale|neural|anti_?lag|present_queue|xefg"),
    ("hdr", r"hdr|gamma|exposure|tonemap|paper_white|nits"),
    ("overlay", r"overlay|panel|hud|menu|stats|advisor|toast|fps_line|language|achievement|what_limits|boot_hint|motion_reduc|reduce_motion|chord|pause_|title_|notify|specs|perf_"),
    ("memory", r"budget|vram|memory|cache|stream|heap|thread|pool|preload|prewarm|residen|worker|pipelin|async|copies|relay|card_|join_|thin|batch|barrier|cvv|resid|rebar|trim|port_const|placed_fill|soft_views|early_depth|no_back|inplace|record|priority|low_mem|submit|transfer_queue|processor|core_reserve|shader_loops|loop_exit|warm|siblings|wave_mode|shader_replace|bake_flush|patches"),
    ("light", r"shadow|light|reflect|illumin|ray_tracing|^rt_|_rt$|bvh|ambient|volumetric|fog|mirror|probe|ssro|water|glow|cloud|(^|_)air|specular|gi_|dark|alpha_"),
    ("detail", r"texture|detail|quality|lod|tessell|distance|aniso|mip|hair|fur|decal|pom|vehicle|ped_|people|weapon|tree|grass|imposter|cull|decoration|damage|subsurface|particle|surface|geometry|msaa|vrs|painted|density"),
    ("picture", r"vignette|grain|blur|depth_of_field|dof|lens|heat|bloom|chrom|weather|rain|colou?r|filter|display|window|fullscreen|resolution|console|res$|adapter|monitor|stretch|aspect|ultrawide|intro|movies|skip|preset|screen|border|picture|dark|^graphics$|edition|city_pack|build$"),
]


def group(key, label):
    key = re.sub(r"^(darner|victory)_(menu_)?", "", key.lower())
    for text in (key, label.lower().replace(" ", "_")):
        for name, rule in GROUPS:
            if re.search(rule, text):
                return name
    return "other"


LANGUAGES = {"en": "English", "de": "Deutsch", "fr": "Français", "pl": "Polski", "tr": "Türkçe", "zh-CN": "简体中文", "zh-TW": "繁體中文", "es": "Español", "pt-BR": "Português", "ru": "Русский", "it": "Italiano", "ja": "日本語", "ko": "한국어", "uk": "Українська", "ar": "العربية"}


def value_name(v, given=None):
    n = given if given else v
    if re.fullmatch(r"\d+x\d+", n, re.I):
        return n.lower().replace("x", " \u00d7 ")
    if re.fullmatch(r"[-+]?[\d./%x]+", n):
        return n
    if not given and re.fullmatch(r"-?[\d.]+", n) is None:
        n = n.replace("_", " ").replace("-", " ")
    return words(re.sub(r"(\d)x(\d{3})", "\\1 \u00d7 \\2", n, flags=re.I))


def option(file, key, label, about="", values=None, section=None, restart=True, untested=False, number=None, names=None):
    label = re.sub(r"\s*\((restart|live)\)$", "", label, flags=re.I)
    o = {"file": file, "key": key, "label": words(label), "group": group(key, label)}
    if section:
        o["section"] = section
    d = short(about) if about else ""
    if d and d.lower() != o["label"].lower():
        o["about"] = d
    if number:
        o["number"] = number
    else:
        o["values"] = [[v, LANGUAGES.get(v) if key == "language" and v in LANGUAGES else value_name(v, (names or {}).get(v))] for v in values]
    if untested:
        o["untested"] = True
    if not restart:
        o["live"] = True
    return o


SECTIONS = {"Picture": "picture", "Untested": "untested", "Controls": "controls", "DualSense": "dualsense", "Speed": "speed", "Extras": "extras", "Misc": "misc", "Settings": "settings"}


def larp(src, table, extra=()):
    """The options of a LarpCity-style settings.ini."""
    text = (src / table).read_text(encoding="utf-8")
    rows = load([src / table])
    for p, name in extra:
        rows += load([src / p, src / table], name)
    at_launch = re.search(r"fn at_launch\(&self\) -> bool \{(.*?)\n    \}", text, re.S)
    body = at_launch[1] if at_launch else ""
    out = []
    for r in rows:
        assert "bad" not in r and all(not c.startswith("?") for c in r["values"]), r
        if not r["values"]:  # typed in its own menu
            continue
        if "OutputSize" in body and r["target"].startswith("Target::OutputSize"):
            continue
        if "When::Start" in body and r["when"] == "Start" and not r["target"].startswith("Target::Pad"):
            continue
        out.append(option("settings", r["key"], r["label"], r["about"] if not r["about"].startswith("?") else "", r["values"], SECTIONS[r["page"]], r["when"] == "Start", r["page"] == "Untested"))
    return out


def pairs(text, consts):
    text = text.strip().lstrip("&").strip()
    if text in consts:
        text = consts[text]
    return [(lit(a), lit(b)) for a, b in re.findall(r'\(\s*("(?:[^"\\]|\\.)*")\s*,\s*("(?:[^"\\]|\\.)*")\s*,?\s*\)', text)]


def flat(o, p=""):
    for k, v in o.items():
        if isinstance(v, dict):
            yield from flat(v, p + k + ".")
        else:
            yield p + k, str(v)


def menu(src, extra, locale, skip):
    """The rows a LarpCity-style build keeps in menu_style.ini."""
    t = strip((src / extra).read_text(encoding="utf-8"))
    say = {k.removeprefix("messages."): v for k, v in flat(json.loads((src / locale).read_text(encoding="utf-8")))}
    consts = {m[1]: m[2] for m in re.finditer(r"const (\w+): &\[\(&str, &str\)\] = (&\[.*?\]);", t, re.S)}
    i = t.index("[", t.index("= &", t.index("STARTS: &[Start]")))
    out = []
    for row in split(t[i + 1 : close(t, i)]):
        f = {}
        for x in split(row[row.index("{") + 1 : close(row, row.index("{"))]):
            k, _, v = x.partition(":")
            f[k.strip()] = v.strip()
        key = lit(f["key"])
        if f["store"] != "Store::Menu" or key in skip or f"look.start.{key}.label" not in say:
            continue
        # No value is what the build does without the line.
        vals = [(v, n) for v, n in pairs(f["values"], consts) if v]
        if not vals:
            continue
        out.append(option("menu", key, say[f"look.start.{key}.label"], say.get(f"look.start.{key}.about", ""), [v for v, _ in vals], names={v: say.get(n, n) for v, n in vals}))
    return out


def items(src, path, file, skip):
    """The F1 menu of the VIctory builds: a line per environment variable."""
    t = strip((src / path).read_text(encoding="utf-8"))
    consts = {m[1]: m[2] for m in re.finditer(r"const (\w+): &\[\(&str, &str\)\] = (&\[.*?\]);", t, re.S)}
    names = {m[1]: m[2] for m in re.finditer(r'const (\w+): &str = "([^"]+)";', t)}
    help_ = {m[1] or names.get(m[2]): " ".join(lit(x) for x in re.findall(r'"(?:[^"\\]|\\.)*"', m[3])) for m in re.finditer(r'(?:"(\w+)"|(\b[A-Z_]+\b)) => &?\[((?:\s*"(?:[^"\\]|\\.)*",?)+\s*)\]', t)}
    out, seen = [], set()
    for m in re.finditer(r'Item \{ var: ("?)(\w+)\1, label: ("(?:[^"\\]|\\.)*"), values: (&\[.*?\]|\w+), live: (\w+)', t, re.S):
        key = m[2] if m[1] else names.get(m[2])
        vals = pairs(m[4], consts)
        if not key or key in seen or key in skip or len(vals) < 2:
            continue
        seen.add(key)
        out.append(option(file, key, lit(m[3]), help_.get(key, ""), [v for v, _ in vals], restart=m[5] != "true", names=dict(vals)))
    return out


def kilo(src):
    """Stellar starts it without its script, so only what the game itself takes from launch variables counts."""
    preset = set(re.findall(r'if not defined (VICTORY_\w+)', (src / "Play-VIctory.cmd").read_text(encoding="utf-8")))
    out = []
    for o in items(src, "crates/victory-gpu/src/host/menu.rs", "env", ITEM_SKIP | {"VICTORY_MFG_UNLOCKER", "VICTORY_FORCE_MFG_RTX40"}):
        o["values"] = [v for v in o["values"] if v[0]]
        if not o["key"].startswith("VICTORY_MENU_") and len(o["values"]) > (1 if o["key"] in preset else 0):
            out.append(o)
    return out


def foxhound(src):
    t = strip((src / "launcher/Launcher.cs").read_text(encoding="utf-8-sig"))
    i = t.index("public static Opt[] Options(Card card)")
    t = t[i : t.index("};", t.index("return new Opt[]", i))]
    out = []
    for m in re.finditer(r"new Opt\(", t):
        a = split(t[m.end() : close(t, m.end() - 1)])
        strings = lambda x: [lit(s) for s in re.findall(r'"(?:[^"\\]|\\.)*"', x)]
        key = strings(a[1])[0]
        if key in ("profile", "log"):  # the save in use, and a log for its makers
            continue
        if key == "vram":
            vals = ["auto", "6", "8", "10", "12", "16", "20", "24"]
            names = {v: "Auto" if v == "auto" else v + " GB" for v in vals}
        else:
            # Where the list depends on the card, the longest one: the rest is left out by its launcher.
            v, n = (max(re.findall(r"new string\[\] \{(.*?)\}", x, re.S), key=len, default="") for x in (a[5], a[6]))
            vals, names = strings(v), strings(n)
            if len(vals) != len(names) or len(vals) < 2:
                print("  foxhound", key, "left out")
                continue
            names = {x: re.sub(r"\s*\(.*", "", y) for x, y in zip(vals, names)}
        out.append(option("foxhound", key, strings(a[2])[0], " ".join(strings(a[7])) if len(a) > 7 else "", vals, restart=a[3].strip() != "true", names=names))
    return out


SWITCH = {"1": "On", "0": "Off"}
# launcher.txt and overlay.txt, as its launcher's choices.rs reads them.
REVICTORY = [
    ("overlay", "fsr_profile", "Upscaling", "AMD FSR makes the full picture from a smaller one", {"off": "The game's own", "native": "Native", "quality": "Quality", "balanced": "Balanced", "performance": "Performance", "ultra-performance": "Ultra performance"}),
    ("overlay", "fsr_version", "FSR version", "FSR 4 runs where the driver offers it", {"4": "FSR 4", "3": "FSR 3.1"}),
    ("overlay", "fsr_framegen", "Frame generation", "Needs upscaling to be on", SWITCH),
    ("overlay", "frame_interval_ms", "Frame rate cap", "", {"33.333": "30 fps", "25.000": "40 fps", "16.667": "60 fps", "0.000": "No limit"}),
    ("launcher", "dlss", "NVIDIA DLSS", "Upscales in place of FSR on RTX cards", SWITCH),
    ("launcher", "dlss_fg", "DLSS frame generation", "Above 2x needs an RTX 50 card", {"0": "Off", "2": "2x", "3": "3x", "4": "4x", "5": "5x", "6": "6x"}),
    ("launcher", "framegen_3", "Use FSR 3.1 frame generation", "Also where the FSR 4 one is offered", SWITCH),
    ("launcher", "output", "Output resolution", "", {x: x for x in "native 1280x720 1920x1080 2560x1440 1920x1200 2560x1600 2560x1080 3440x1440 3840x1600 3840x1080 5120x1440 5120x2160 3840x2160".split()}),
    ("launcher", "ultrawide", "Ultrawide picture", "Shows more at the sides on 21:9 and 32:9 screens", SWITCH),
    ("launcher", "borderless", "Borderless fullscreen", "", SWITCH),
    ("launcher", "hdr", "HDR", "Used while Windows HDR is on", SWITCH),
    ("launcher", "hdr_peak", "HDR peak brightness", "", {v: v + " nits" for v in "400 600 800 1000 1500 2000 4000".split()}),
    ("launcher", "ray_tracing", "Hardware ray tracing", "", SWITCH),
    ("launcher", "pc_quality", "Lighter PC quality", "Slightly lower shadows, water and detail distance", SWITCH),
    ("launcher", "performance_mode", "Low quality preset at start", "", SWITCH),
    ("launcher", "fast", "Fast mode", "Its makers' set of speed changes", SWITCH),
    ("launcher", "stream", "Faster streaming", "", SWITCH),
    ("launcher", "soft", "Soft memory pages", "", SWITCH),
    ("launcher", "gpu_opt", "GPU optimisations", "", SWITCH),
    ("launcher", "inplace", "Card reads game memory", "", {"0": "Off", "1": "Windows", "2": "Windows and buffers"}),
    ("launcher", "threads", "Worker threads", "", {v: v.capitalize() for v in ("auto", "low", "medium", "high", "max")}),
    ("launcher", "log_stats", "Extra numbers in the log", "", SWITCH),
    ("launcher", "skip_intro", "Skip the intro movie", "", SWITCH),
    ("launcher", "prepare", "Prepare shaders before each start", "", SWITCH),
    ("launcher", "prompts", "Button prompts", "", {"auto": "Auto", "playstation": "PlayStation", "keyboard": "Keyboard"}),
    ("launcher", "kbm", "Mouse and keyboard controls", "", SWITCH),
    ("launcher", "phone_youtube", "YouTube on the in-game phone", "", SWITCH),
]


def revictory(src):
    t = (src / "apps/victory/src/launcher/choices.rs").read_text(encoding="utf-8")
    out = []
    for file, key, label, about, values in REVICTORY:
        assert f'"{key}"' in t and (values is SWITCH or all(f'"{v}"' in t or v.isdigit() or "x" in v for v in values)), key
        out.append(option(file, key, label, about, list(values), names=values))
    return out


def lmb(src):
    t = strip((src / "crates/larp-settings-core/src/registry.rs").read_text(encoding="utf-8"))
    kinds = {m[1]: [lit(x) for x in re.findall(r'\bc\(("[^"]*")', m[2])] for m in re.finditer(r"const (\w+): Kind = Kind::Enum\(&\[(.*?)\]\)", t, re.S)}
    i = t.index("registry! {", t.index("macro_rules! registry") + 30)
    i = t.index("{", i)
    out = []
    for block in re.finditer(r"\w+ / (\w+) / \w+ \{", t[i : close(t, i)]):
        j = i + block.end() - 1
        for line in split(t[j + 1 : close(t, j)], ";"):
            a = split(line)
            if len(a) != 9:
                continue
            section, key, label, default = lit(a[1]), lit(a[2]), lit(a[3]), lit(a[7])
            if section in ("updates", "meta"):
                continue
            kind, base = a[6], dict(section=section, restart=a[4] == "Restart", untested=block[1] == "Experimental")
            if kind == "Kind::Bool":
                out.append(option("lmb", key, label, "", ["true", "false"], names={"true": "On", "false": "Off"}, **base))
            elif kind.startswith("int("):
                lo, hi, step, unit = split(kind[4:-1])
                out.append(option("lmb", key, label, number=[int(lo), int(hi), int(step), lit(unit)], **base))
            elif kind.startswith("floats("):
                out.append(option("lmb", key, label, "", [x.rstrip("0").rstrip(".") if "." in x else x for x in re.findall(r"[\d.]+", kind)], **base))
            elif kind == "Kind::Text":
                continue
            else:
                vals = kinds.get(kind) or [lit(x) for x in re.findall(r'"[^"]*"', kind)]
                if len(vals) > 1:
                    out.append(option("lmb", key, label, "", vals, **base))
            if out and out[-1]["key"] == key:
                out[-1]["default"] = {"on": "true", "off": "false"}.get(default, default) if kind == "Kind::Bool" else default
    return out


# Kept in Stellar's own rows or not a choice of one value.
MENU_SKIP = {"graphics_preset", "display_mode", "panel_shown", "picture_preset", "stream_budget"}
ITEM_SKIP = {f"{p}_{k}" for p in ("DARNER", "VICTORY") for k in ("MENU_CONSOLE", "MENU_PRESET", "MENU_PAGE", "ADAPTER")}

BUILDS = {
    "larpcity": lambda s: larp(s, "crates/larp-game/src/settings.rs") + menu(s, "crates/larp-hle/src/settings/extra.rs", "locales/en.json", MENU_SKIP),
    "larp-amd": lambda s: larp(s, "crates/larp-game/src/settings.rs") + menu(s, "crates/larp-hle/src/settings/extra.rs", "locales/en.json", MENU_SKIP),
    "revictory": revictory,
    "cnf": lambda s: larp(s, "crates/larp-game/src/settings.rs"),
    "vodka": lambda s: larp(s, "crates/larp-game/src/settings.rs", [("crates/larp-hle/src/settings/panels.rs", "EXTRA")]),
    "vodka-rdna": lambda s: larp(s, "crates/larp-game/src/settings.rs", [("crates/larp-hle/src/settings/panels.rs", "EXTRA")]),
    "kestrel-next": lambda s: larp(s, "crates/kn-game/src/settings.rs"),
    "gimzzy": lambda s: larp(s, "crates/larp-game/src/settings.rs"),
    "darner": lambda s: larp(s, "crates/darner-game/src/settings.rs") + menu(s, "crates/darner-hle/src/settings/extra.rs", "locales/en.json", MENU_SKIP),
    "revive": lambda s: larp(s, "runtime/crates/vx-game/src/settings.rs") + menu(s, "runtime/crates/vx-hle/src/settings/extra.rs", "runtime/locales/en.json", MENU_SKIP),
    "justcity": lambda s: items(s, "crates/darner-gpu/src/host/menu.rs", "justcity", ITEM_SKIP),
    "kilo-nvidia": kilo,
    "foxhound": foxhound,
    "larp-more-better": lmb,
}


def main():
    src = Path(sys.argv[1])
    out = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    for id_, read in BUILDS.items():
        if not (src / id_).is_dir():
            print(id_, "has no clone, kept as it was")
            continue
        rows, seen = [], set()
        for o in read(src / id_):
            if (o["file"], o["key"]) not in seen:
                seen.add((o["file"], o["key"]))
                rows.append(o)
        out[id_] = rows
        print(id_, len(rows))
    lines = [f" {json.dumps(k)}: [\n" + ",\n".join("  " + json.dumps(o, ensure_ascii=False) for o in v) + "\n ]" for k, v in sorted(out.items())]
    OUT.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
