"""Build 云穹总站, a synthetic one-million-block structure-preview scene.

Run python -B -X utf8 examples/station.py -o out/station.json.
The north entrance faces -Z. Tracks run along Z on a 24-block structural grid.
"""
import argparse
import json
import math
from pathlib import Path

MATERIALS = {
    "lime": dict(name="象牙石灰岩", color="#E3D8BF"),
    "ash": dict(name="雾灰砂岩", color="#B0A795"),
    "white": dict(name="白石浮雕", color="#FFF2D0"),
    "blue": dict(name="蓝灰花岗岩", color="#58697A"),
    "iron": dict(name="铸铁路网", color="#304457"),
    "jade": dict(name="孔雀蓝釉瓦", color="#14616D"),
    "sea": dict(name="海绿铜瓦", color="#30888A"),
    "night": dict(name="深青珐琅", color="#143C4B"),
    "brass": dict(name="黄铜镶边", color="#E4AB55"),
    "rust": dict(name="红铜", color="#B5633F"),
    "red": dict(name="朱红车漆", color="#A53E35"),
    "amber": dict(name="蜜色窗芯", color="#FFCA71", glow=0.15),
    "lamp": dict(name="乳白灯球", color="#FFE4A1", glow=0.48),
}
PARTS = {
    "viaduct": "高架石拱", "deck": "桥面桁架", "stairs": "迎宾阶梯",
    "track": "股道与枕木", "platform": "站台与候车席", "train": "城际列车",
    "canopy": "站台雨棚", "aisle": "侧廊拱窗", "ribs": "穹顶桁架",
    "gallery": "空中廊桥", "wire": "接触网与吊灯",
    "roof": "琉璃瓦与天窗", "portal": "正门与玫瑰窗", "tower": "双钟塔",
}
SIDES = (-1, 1)
RUN_AXES = ((0, 0, 1), (0, 1, 0), (1, 0, 0))
# Centre, half-width, spring line and rise for the main and side vaults.
VAULTS = ((0, 72, 94, 56), (-108, 36, 74, 25), (108, 36, 74, 25))
PIERS = range(-144, 145, 24)
BAYS = range(-120, 145, 24)
TARGET = 1_000_000


def arc(x, radius, height):
    return round(height * math.sqrt(max(0, 1 - (x / radius) ** 2)))


class Station:
    """Resolve joints once in model space, then emit disjoint runs.

    A detail placed on an existing block owns the joint. Coordinate sorting
    gives the same input order even if placement order changes elsewhere.
    """

    def __init__(self):
        self.cells = {}
        self.codes = {p: {m: (m, i) for m in MATERIALS} for i, p in enumerate(PARTS)}

    def part(self, name):
        self.palette = self.codes[name]

    def put(self, x, y, z, material):
        self.cells[x, y, z] = self.palette[material]

    def post(self, x, low, high, z, material):
        for y in range(low, high + 1):
            self.put(x, y, z, material)

    def rail(self, x, y, start, end, material):
        for z in range(start, end + 1):
            self.put(x, y, z, material)

    def ring(self, x, y, z, radius, material):
        for side in SIDES:
            for i in range(-radius, radius + 1):
                self.put(x + side * radius, y, z + i, material)
                self.put(x + i, y, z + side * radius, material)

    def boxes(self):
        # Longest straight runs preserve thin braces, ribs and tracery compactly.
        cells = self.cells.copy()
        for x, y, z in sorted(cells):
            code = cells.pop((x, y, z), None)
            if code is None:
                continue
            lengths = []
            for dx, dy, dz in RUN_AXES:
                n = 1
                while cells.get((x + dx*n, y + dy*n, z + dz*n)) == code:
                    n += 1
                lengths.append(n)
            n = max(lengths)
            dx, dy, dz = RUN_AXES[lengths.index(n)]
            for i in range(1, n):
                del cells[x + dx*i, y + dy*i, z + dz*i]
            yield [x, y, z, 1+dx*(n-1), 1+dy*(n-1), 1+dz*(n-1), *code, 1]


def arcade(s):
    s.part("viaduct")
    for x in PIERS:
        for z in BAYS:
            for y, r, mat in ((0, 4, "blue"), (1, 3, "ash"), (2, 3, "lime"),
                              (18, 3, "lime"), (19, 3, "brass"), (20, 4, "white")):
                s.ring(x, y, z, r, mat)
                s.ring(x, y, z, r-1, mat)
            for a in SIDES:
                for b in SIDES:
                    s.post(x+2*a, 2, 19, z+2*b, "white")
                    s.post(x+a, 2, 19, z+b, "ash")
                    for y in (5, 14):
                        s.put(x+3*a, y, z+b, "ash")
                        s.put(x+a, y, z+3*b, "ash")
                    s.post(x+2*a, 2, 19, z+b, "ash")
                    s.post(x+a, 2, 19, z+2*b, "lime")
            for along_x in (True, False):
                if (along_x and x == PIERS[-1]) or (not along_x and z == BAYS[-1]):
                    continue
                # Cut stone voussoirs with a recessed centre and a projecting gold key.
                for t in range(1, 24):
                    h = 20 + arc(t-12, 10, 10)
                    for d in (-1, 0, 1):
                        u, v = (x+t, z+d) if along_x else (x+d, z+t)
                        if not d:
                            s.post(u, h, 32, v, "ash" if t%4 else "lime")
                        else:
                            s.post(u, h, h+1, v, "white" if t%3 else "lime")
                        if t == 12:
                            s.post(u, 29, 32, v, "brass")
                    if t == 12:
                        u, v = (x+t, z) if along_x else (x, z+t)
                        s.post(u, 25, 28, v, "iron")
                        s.post(u, 23, 24, v, "lamp")
    s.part("deck")
    for x in PIERS:
        for d in (-3, 0, 3):
            for y in (32, 37):
                s.rail(x+d, y, -120, 144, "iron")
            for z in range(-120, 145):
                h = abs(z%10 - 5)
                s.post(x+d, 32+h, 33+h, z, "brass" if h == 2 else "blue")
    for z in range(-120, 145, 6):
        for x in range(-144, 145):
            s.put(x, 37, z, "iron")
            s.put(x, 33, z, "blue")
            h = abs(x%8 - 4)
            s.post(x, 33+h, 34+h, z, "rust" if h == 2 else "blue")


def steps(s):
    s.part("stairs")
    for t in range(41):
        z = -163+t
        for x in range(-63, 64):
            s.post(x, max(0, t-1), t, z, "white" if x%12 == 0 else "lime")
        for x in range(-60, 61, 24):
            s.post(x, t+1, t+2, z, "brass")
            if t%8 == 0:
                s.post(x, t+1, t+5, z, "blue")
                s.post(x, t+6, t+7, z, "lamp")
            if t%10 == 0:
                s.post(x, 0, t-2, z, "ash")
    for x in range(-144, 145):
        for z in range(-122, -95):
            p = (abs(x)+z)%8 == 0 or (abs(x)-z)%8 == 0
            s.put(x, 40, z, "brass" if p else ("ash" if (x//4+z//4)%2 else "lime"))


def above_stairs(z):
    return -72 < z < -36 or 72 < z < 108


def railway(s):
    for x in PIERS:
        s.part("platform")
        for d in range(-6, 7):
            for z in range(-95, 145):
                mat = ("brass" if abs(d) == 6 else "white" if abs(d) == 5 else
                       "blue" if (z+d)%8 == 0 or (z-d)%8 == 0 else "ash")
                s.put(x+d, 40, z, mat)
            if d%3 == 0:
                s.rail(x+d, 39, -96, 144, "blue")
        for z in range(-84, 144, 24):
            if z in (-60, 84):
                continue
            for d in SIDES:
                for i in range(-3, 4):
                    s.put(x+d, 42, z+i, "rust")
                    s.put(x, 43, z+i, "brass")
                    if i%3 == 0:
                        s.put(x+d, 41, z+i, "iron")
                        s.put(x, 42, z+i, "iron")
        if x%72:
            s.part("canopy")
            for z in range(-96, 145, 12):
                if above_stairs(z):
                    continue
                s.post(x, 41, 54, z, "iron")
                for d in range(-6, 7):
                    s.post(x+d, 48+abs(d), 49+abs(d), z, "brass")
                    s.put(x+d, 54, z, "blue")
                for d in SIDES:
                    s.post(x+3*d, 51, 53, z, "lamp")
            for d in range(-6, 7):
                h = 54+abs(d)//3
                for z in range(-96, 145):
                    if above_stairs(z):
                        continue
                    s.put(x+d, h, z, "brass" if abs(d) == 6 else ("jade" if z%6 else "sea"))
                    if d and d%3 == 0:
                        s.put(x+d, h-1, z, "night")
        if x != PIERS[-1]:
            s.part("track")
            for d in (-3, 3):
                s.rail(x+12+d, 39, -95, 144, "iron")
                s.rail(x+12+d, 37, -95, 144, "blue")
            for z in range(-94, 145, 2):
                for d in range(-5, 6):
                    s.put(x+12+d, 38, z, "rust" if abs(d) != 3 else "blue")
    s.part("train")
    for x, start, cars in ((-132, 1, 4), (-84, -58, 5), (-36, -90, 6),
                           (12, -42, 4), (60, -84, 6), (108, -14, 5)):
        paint = "red" if x%96 == 60 else "jade"
        for car in range(cars):
            a = start+car*31
            s.rail(x, 41, a, a+30 if car < cars-1 else a+29, "iron")
            for t in range(30):
                z = a+t
                w = 3 if t in (0, 29) else 4
                for d in range(-w, w+1):
                    s.put(x+d, 42, z, "blue")
                    s.put(x+d, 50-(abs(d) == w), z, "lime" if t%5 else "ash")
                    if t in (0, 29):
                        s.post(x+d, 43, 49, z, paint)
                        if abs(d) in (1, 2):
                            s.post(x+d, 46, 48, z, "night")
                            s.put(x+d, 44, z, "lamp" if not car and not t else "brass")
                for side in SIDES:
                    if t%20 in (3, 4, 6, 7):
                        s.post(x+3*side, 40, 41, z, "iron")
                    u = x+w*side
                    s.post(u, 43, 45, z, paint)
                    s.post(u, 46, 48, z, "amber" if 2 < t < 27 and t%4 else "white")
                    s.put(u, 45, z, "brass")
                    if t in (1, 2, 27, 28):
                        s.post(u, 43, 48, z, "night")


def aisles(s):
    s.part("aisle")
    for x in (-144, -72, 72, 144):
        high = 74 if abs(x) == 144 else 94
        for z in BAYS:
            for side in SIDES:
                for d in (-2, 0, 2):
                    s.post(x+d, 41, high, z+side*2, "white" if d else "brass")
                    s.post(x+side*2, 41, high, z+d, "lime")
            for y in (41, 42, 46, 68, 70, 73, 74, high):
                s.ring(x, y, z, 3, "brass" if y in (46, 70) else "ash")
            if z == BAYS[-1]:
                continue
            for t in range(1, 24):
                h = 59+arc(t-12, 10, 12)
                s.post(x, h, 74, z+t, "lime" if t%3 else "ash")
                for side in SIDES:
                    s.post(x+side, h, h+1, z+t, "brass" if t%4 == 0 else "white")
                if high > 74:
                    for y in range(75, high+1):
                        if t%4 == 0 or y%6 == 2:
                            s.put(x, y, z+t, "iron")
                        elif (t+y)%8 in (0, 1) or (t-y)%8 in (0, 1):
                            s.put(x, y, z+t, "amber")
                elif 3 <= t <= 21:
                    for y in range(43, h):
                        if t%4 == 0 or y%8 == 3:
                            s.put(x, y, z+t, "night")
                        elif y >= 59 and abs(t-12) <= 8:
                            s.put(x, y, z+t, "amber" if (y+t)%4 else "brass")
                        elif abs((y+t)%8-4) <= 1 or (y-t)%8 == 0:
                            s.put(x, y, z+t, "sea")
        for y in (43, 71, 74, high):
            s.rail(x, y, -120, 144, "brass" if y == 74 else "lime")
            s.rail(x+(1 if x > 0 else -1), y, -120, 144, "white")
        for z in range(-120, 145, 2):
            s.post(x, 41, 43, z, "iron")


def vaults(s):
    for cx, radius, spring, rise in VAULTS:
        for d in range(-radius, radius+1):
            x = cx+d
            y = spring+arc(d, radius, rise)
            inner = spring+arc(max(0, abs(d)-1), radius, rise)
            s.part("ribs")
            for z in range(-120, 145, 12):
                s.post(x, y-7, inner-7, z, "night")
                s.post(x, y, inner, z, "brass")
                h = abs(d%14-7)
                s.post(x, y-h, inner-h+1, z, "rust" if h == 3 else "iron")
                if d%6 == 0:
                    s.post(x, y-7, y, z, "blue")
                if z%24 == 0:
                    for side in SIDES:
                        s.post(x, y-8, inner-7, z+side, "white")
                        s.post(x, y, inner+1, z+side, "brass")
            if d%6 == 0:
                s.rail(x, y-7, -120, 144, "iron")
            s.part("roof")
            for z in range(-123, 148):
                if abs(d) <= 5 and cx == 0:
                    continue
                k = abs(d)%12
                if k <= 4 or k == 11 or z%24 in (0, 1, 23):
                    tile = "brass" if k == 0 or z%24 == 0 else (
                        "sea" if (abs(d)+z//3)%4 == 0 else "jade")
                    s.post(x, y+1, inner+1, z, tile)
                elif z%4 == 0 or k == 8:
                    s.post(x, y+1, inner+1, z, "night")
                elif (z+d)%6 in (0, 1) or (z-d)%6 in (0, 1):
                    s.post(x, y+1, inner+1, z, "sea")
        if not cx:
            for d in range(-6, 7):
                y = 163-abs(d)//2
                s.rail(d, y, -123, 147, "brass" if d in (-6, 0, 6) else "jade")
                if d%2 == 0:
                    s.rail(d, y+1, -123, 147, "sea")
            for x in (-6, 6):
                for z in range(-123, 148):
                    if z%4 == 0:
                        s.post(x, 150, 160, z, "brass")
                    elif z%2 == 0:
                        s.post(x, 151, 157, z, "amber")
                s.rail(x, 157, -123, 147, "night")
            for z in range(-120, 145, 24):
                s.post(0, 164, 169, z, "brass")
                s.put(0, 170, z, "lamp")


def dial(s, cx, cy, cz, radius, dx, dz):
    """An enamel dial facing the outward normal, with a relief brass bezel."""
    for u in range(-radius-1, radius+2):
        for v in range(-radius-1, radius+2):
            r = math.hypot(u, v)
            x, z = cx+dz*u, cz-dx*u
            if r <= radius+1:
                s.put(x, cy+v, z, "night" if r <= radius-1 else "brass")
            if r <= radius:
                hand = (0 <= v <= radius-3 and abs(u) <= 0.5) or (
                    abs(u+v) <= 1 and 0 <= v <= radius//2)
                hour = abs(math.sin(6*math.atan2(u, v))) < 0.3
                if hand or r >= radius-1 or (hour and r >= radius-3):
                    s.put(x+dx, cy+v, z+dz, "white" if hand else "brass")
    s.put(cx+2*dx, cy, cz+2*dz, "lamp")


def facade(s):
    s.part("portal")
    for side, z in ((-1, -120), (1, 144)):
        for d in range(-144, 145):
            main = abs(d) <= 72
            u = d if main else abs(d)-108
            radius, rise, spring = (72, 56, 94) if main else (36, 25, 74)
            h = spring+arc(u, radius, rise)
            # A three-dimensional, stepped archivolt frames an open fanlight.
            edge = arc(max(0, abs(u)-1), radius, rise)+spring
            for k in range(6):
                s.post(d, h-6+k//2, edge+1-k//2, z+side*k,
                       ("iron", "night", "brass", "lime", "white", "brass")[k])
            for y in range(spring, h-5):
                r = math.hypot(u, (y-spring)*radius/rise)
                angle = math.atan2(y-spring, u)
                if abs(r-round(r/12)*12) < 0.95:
                    s.put(d, y, z, "brass" if round(r/12)%2 else "sea")
                elif abs(math.sin(angle*(24 if main else 12))) * r < (21 if main else 11):
                    s.put(d, y, z, "night")
                elif abs(r-round(r/6)*6) < .85:
                    s.put(d, y, z, "sea")
            gate = 80 if main else 59
            for y in range(gate, spring):
                if d%4 == 0 or y%6 == 0:
                    s.put(d, y, z, "iron")
                elif (d+y)%10 in (0, 1) or (d-y)%10 in (0, 1):
                    s.put(d, y, z, "sea")
            for y in (gate, spring, spring+1):
                for i in range(4):
                    s.put(d, y, z+i*side, "brass" if i == 3 else "white")
            if side > 0:
                if d%24 == 0:
                    s.post(d, 41, gate-1, z, "lime")
                continue
            # Three large entry arches, with a lower arcade in either wing.
            pitch = 48 if main else 24
            t = d%pitch-pitch//2
            arch = (56 if main else 49)+arc(t, pitch//2-3, 21 if main else 8)
            for k in range(4):
                s.post(d, arch, arch+2, z-k, ("ash", "lime", "white", "brass")[k])
            if abs(t) >= pitch//2-3:
                for k in (0, 3, 6):
                    s.post(d, 41, arch, z-k, "lime" if k < 6 else "white")
                for y in (40, 41, 43, 48, 55):
                    for k in range(7):
                        s.put(d, y, z-k, "brass" if y == 48 else "ash")
            for y in range(arch+3, gate):
                s.put(d, y, z, "ash" if d%4 == 0 or y%4 == 0 else "amber")
            if t%6 == 0:
                s.post(d, gate-5, gate+5, z-4, "brass")
                s.post(d, gate-6, gate-5, z-4, "lamp")
        for d in range(-17, 18):
            for k in range(1, 6):
                s.put(d, 94, z+side*k, "jade")
        dial(s, 0, 100, z+side*5, 16, 0, side)


def towers(s):
    s.part("tower")
    for cx in (-94, 94):
        cz = -118
        # Corner turrets and arcaded setbacks, with a clock on each face.
        for low, high, r in ((40, 75, 16), (76, 110, 14), (111, 142, 12), (143, 160, 10)):
            for y in range(low, high+1):
                for side in SIDES:
                    for d in range(-r, r+1):
                        w = abs(d)
                        if w >= r-2:
                            mat = "white" if w == r-1 else "lime"
                        elif y in (low, low+1, high-2, high):
                            mat = "ash"
                        elif high == 142:
                            mat = "jade"
                        elif w%5 == 0 or (y-low)%10 == 0:
                            mat = "iron"
                        elif y > low+4 and y < high-4:
                            mat = "amber" if w%5 in (1, 2) else "night"
                        else:
                            mat = "lime"
                        s.put(cx+side*r, y, cz+d, mat)
                        s.put(cx+d, y, cz+side*r, mat)
            for y, dr in ((low, 1), (high-3, 1), (high-2, 2), (high-1, 2), (high, 1)):
                for k in range(dr+1):
                    s.ring(cx, y, cz, r+k, "brass" if y == high-1 else "white")
            for side in SIDES:
                for a in SIDES:
                    x, z = cx+a*r, cz+side*r
                    for y in range(low, high+5):
                        s.ring(x, y, z, 1, "lime" if y%6 else "white")
                    s.post(x, high+4, high+9, z, "brass")
                    s.put(x, high+10, z, "lamp")
                if high == 142:
                    dial(s, cx, 126, cz+side*(r+1), 10, 0, side)
                    dial(s, cx+side*(r+1), 126, cz, 10, side, 0)
        for y in range(161, 189):
            t = (y-161)/27
            radius = 1+10*(1-t)**1.65
            for a in range(-12, 13):
                for b in range(-12, 13):
                    if abs(math.hypot(a, b)-radius) <= 1.25:
                        spine = a*b == 0 or abs(a) == abs(b)
                        s.put(cx+a, y, cz+b, "brass" if spine or y == 162 else "jade")
        s.post(cx, 186, 198, cz, "brass")
        for y in range(191, 194):
            s.ring(cx, y, cz, 1, "lamp")
        s.ring(cx, 192, cz, 2, "brass")
        for i in range(11):
            s.post(cx+i+1, 195-i//4, 198-i//4, cz, "red" if i < 9 else "brass")


def gallery(s):
    s.part("gallery")
    # Suspended promenades flank the train shed, joined by transverse bridges.
    for x in (-72, 72):
        for d in range(-9, 10):
            for z in range(-120, 145):
                tile = "white" if (z+d)%6 == 0 or (z-d)%6 == 0 else "ash"
                s.put(x+d, 74, z, tile)
                if abs(d) == 9:
                    s.put(x+d, 73, z, "blue")
                    s.put(x+d, 78, z, "brass")
                    if z%2 == 0:
                        s.post(x+d, 75, 77, z, "night")
                    if z%12 == 0:
                        s.post(x+d, 75, 82, z, "lime")
                        s.put(x+d, 83, z, "lamp")
            if d%4 == 0:
                s.rail(x+d, 73, -120, 144, "iron")
        for z in range(-120, 145, 6):
            for d in range(-9, 10):
                s.put(x+d, 73, z, "iron")
                s.post(x+d, 64+abs(d), 65+abs(d), z, "brass")
            s.post(x, 64, 73, z, "iron")
    for z in (-72, 0, 72, 132):
        for x in range(-144, 145):
            for d in range(-5, 6):
                tile = "lime" if ((x+d)%8 and (x-d)%8) else "brass"
                s.put(x, 66, z+d, tile)
                if d%4 == 0:
                    s.put(x, 65, z+d, "iron")
            for side in SIDES:
                v = z+5*side
                s.put(x, 70, v, "brass")
                s.put(x, 60, v, "iron")
                s.put(x, 65, v, "iron")
                h = abs(x%10-5)
                s.post(x, 60+h, 61+h, v, "rust" if h == 2 else "blue")
                if x%2 == 0:
                    s.post(x, 67, 69, v, "night")
                if x%12 == 0:
                    s.post(x, 60, 73, v, "lime")
                    s.put(x, 74, v, "lamp")
                if x%24 == 0:
                    s.post(x+side, 41, 65, v, "white")
            if abs(x)%72 < 4 and x%72 != 0:
                for side in SIDES:
                    for i in range(8):
                        s.post(x, 66+i, 67+i, z+side*(i+5), "lime")
        if z not in (-72, 72):
            continue
        for x in PIERS:
            if x%72 == 0:
                continue
            for d in range(-3, 4):
                for i in range(26):
                    v = z+5+i
                    s.post(x+d, 65-i, 66-i, v, "white" if abs(d) == 3 else "ash")
                    if abs(d) == 3:
                        s.post(x+d, 68-i, 69-i, v, "brass")
                        if i%2 == 0:
                            s.put(x+d, 67-i, v, "blue")


def lighting(s):
    s.part("wire")
    for x in PIERS[:-1]:
        for z in range(-96, 145):
            s.put(x+12, 54, z, "rust")
            h = 55+round(3*((z%24-12)/12)**2)
            s.post(x+12, h, h+1, z, "iron")
            if z%6 == 0:
                s.post(x+12, 54, h, z, "brass")
        for z in range(-96, 145, 24):
            for i in range(25):
                s.put(x+i, 58, z, "blue")
                s.put(x+i, 59+abs(i%6-3), z, "blue")
                s.put(x+i, 62, z, "iron")
                if i%3 == 0:
                    s.post(x+i, 58, 62, z, "brass")
            if z not in (-48, 96):
                s.post(x, 41, 62, z, "iron")
    for z in range(-108, 145, 24):
        for cx in (-108, -36, 0, 36, 108):
            low = 73 if abs(cx) == 108 else 91 if cx else 101
            high = 92 if abs(cx) == 108 else 87+arc(cx, 72, 56)
            s.post(cx, low, high, z, "brass")
            for side in SIDES:
                for i in range(10):
                    s.put(cx+i*side, low, z, "iron")
                    s.put(cx, low, z+i*side, "iron")
                    s.post(cx+i*side, low+9-i, low+10-i, z, "brass")
                    s.post(cx, low+9-i, low+10-i, z+i*side, "brass")
            for d in range(-9, 10):
                for e in range(-9, 10):
                    r = math.hypot(d, e)
                    if abs(r-9) < 0.8 or abs(r-5) < 0.8:
                        s.put(cx+d, low, z+e, "brass")
                        if d%4 == 0 or e%4 == 0:
                            s.post(cx+d, low-3, low-1, z+e, "lamp")
            s.post(cx, low-6, low-1, z, "lamp")


def foundations(s):
    s.part("viaduct")
    for cx in (-94, 94):
        for d in (-14, 14):
            for e in (-14, 14):
                x, z = cx+d, -118+e
                for y in range(40):
                    s.ring(x, y, z, 4, "white" if y%6 == 0 else "ash")
                    if y in (0, 1, 6, 31, 38, 39):
                        s.ring(x, y, z, 5, "brass" if y == 6 else "lime")
        for x in range(cx-18, cx+19):
            for z in range(-136, -99):
                s.put(x, 39, z, "ash" if (x+z)%4 else "blue")
                if x%4 == 0 or z%4 == 0:
                    s.put(x, 38, z, "iron")
    s.part("deck")
    for x in range(-150, 151):
        for z in range(-120, 145):
            if abs((x+12)%24-12) <= 6:
                s.put(x, 38, z, "blue" if (x+z)%6 else "ash")
            elif (x+z)%6 in (0, 1) or (x-z)%6 in (0, 1):
                s.put(x, 36, z, "iron" if (x+z)%6 != 0 else "blue")
            if z%6 == 0 or x%12 == 0:
                s.put(x, 32, z, "iron")
    for x in range(-132, 145, 24):
        for z in range(-120, 145):
            for d in SIDES:
                s.put(x+d, 33, z, "iron")
                h = abs(z%8-4)
                s.post(x+d, 33+h, 34+h, z, "blue" if h != 2 else "rust")
                s.put(x+d, 37, z, "iron")


def trimmings(s):
    # A braced iron frieze at the outer parapets and a continuous station fence.
    s.part("deck")
    for side in SIDES:
        x = side*150
        for z in range(-120, 145):
            for y in (32, 33, 37, 38, 40, 44):
                s.put(x, y, z, "brass" if y in (33, 44) else "blue")
            s.post(x, 33+abs(z%8-4), 34+abs(z%8-4), z, "iron")
            if z%2 == 0:
                s.post(x, 41, 43, z, "iron")
            if z%6 == 0:
                s.post(x, 32, 40, z, "lime")
                for d in range(6):
                    s.post(x-d*side, 36-d, 37-d, z, "white")
            if z%12 == 0:
                s.post(x, 44, 47, z, "brass")
                s.post(x, 48, 49, z, "lamp")
    # Secondary iron chords follow both faces of each roof truss.
    s.part("ribs")
    for cx, radius, spring, rise in VAULTS:
        for d in range(-radius+1, radius):
            x = cx+d
            y = spring+arc(d, radius, rise)
            inner = spring+arc(max(0, abs(d)-1), radius, rise)
            for z in range(-120, 145, 12):
                for side in SIDES:
                    s.post(x, y-5, inner-5, z+side, "blue" if d%6 else "brass")
                    s.post(x, y-3, inner-3, z+side, "iron" if d%6 else "brass")
                    if d%3 == 0:
                        s.post(x, y-7, y, z+side, "rust")


def finials(s):
    # Fit the exact budget with paired brass teeth on the exposed eaves.
    s.part("roof")
    if len(s.cells) > TARGET:
        raise ValueError("主体结构已超出目标格数")
    if (TARGET-len(s.cells))%2:
        s.put(0, 171, -120, "brass")
    for offset in (0, 2, 1, 3):
        for z in range(-120+offset, 145, 4):
            for x in (12, 24, 36, 48, 60, 84, 96, 120, 132):
                if len(s.cells) == TARGET:
                    return
                y = (96+arc(x, 72, 56) if x < 72 else 76+arc(abs(x-108), 36, 25))
                if all((d*x, y, z) not in s.cells and (d*x, y-1, z) in s.cells for d in SIDES):
                    for d in SIDES:
                        s.put(d*x, y, z, "brass")
    if len(s.cells) != TARGET:
        raise ValueError(f"当前设计无法满足目标格数，已生成 {len(s.cells):,} 格")


def build():
    station = Station()
    for construct in (arcade, steps, railway, aisles, vaults, facade, towers,
                      gallery, lighting, foundations, trimmings, finials):
        construct(station)
    return station


def scene(station):
    return dict(
        name="云穹总站", front="north", yaw=-0.49, pitch=0.35,
        parts=[dict(id=key, name=name) for key, name in PARTS.items()],
        materials=MATERIALS,
        initialView="云穹全景",
        views=[
            dict(name="云穹全景", target=[0, 81, 0], span=306, width=440, yaw=-0.49, pitch=0.35),
            dict(name="中央拱门", target=[0, 78, -120], span=159, yaw=0, pitch=0.06),
            dict(name="西侧钟塔", target=[-94, 129, -118], span=102, yaw=-0.42, pitch=0.21),
            dict(name="雨棚与列车", target=[60, 46, 135], span=54, yaw=3.27, pitch=0.15),
            dict(name="桥下拱廊", target=[-144, 21, 12], span=48, yaw=-1.27, pitch=0.03),
            dict(name="天窗脊线", target=[0, 154, -61], span=85, yaw=-0.74, pitch=0.65),
        ],
        boxes=list(station.boxes()),
    )


def main():
    parser = argparse.ArgumentParser(description="生成云穹总站百万格合成场景")
    parser.add_argument("-o", "--output", required=True, type=Path, help="场景 JSON 输出路径")
    args = parser.parse_args()
    model = scene(build())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as out:
        json.dump(model, out, ensure_ascii=False, separators=(",", ":"))
        out.write("\n")
    print(f"{args.output.name}  {TARGET:,} 格  {len(model['boxes']):,} 个长方体")


if __name__ == "__main__":
    main()
