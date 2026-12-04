"""Delivery route planning: puts nearby customers one after another.

Travel times come from OSRM (real roads). If OSRM can't be reached, straight-line distance
is used instead, so planning never fails. The order is solved with Google OR-Tools when it is
installed, otherwise with a built-in nearest-neighbour + 2-opt search (good for up to 50 stops).
"""
import json
import math
import urllib.request
from typing import Optional

from app.config import OSRM_URL

try:  # optional: pip install ortools
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2
    HAVE_ORTOOLS = True
except Exception:  # pragma: no cover - depends on the machine
    HAVE_ORTOOLS = False

Point = tuple[float, float]  # (latitude, longitude)

AVG_KMH = 25.0   # used only when road times are unavailable
DETOUR = 1.3     # roads are longer than straight lines
UNREACHABLE = 10**6


def haversine_km(a: Point, b: Point) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def _straight_matrix(points: list[Point]) -> list[list[int]]:
    """Estimated travel seconds from straight-line distance."""
    n = len(points)
    m = [[0] * n for _ in range(n)]
    for i in range(n):
        for j in range(n):
            if i != j:
                m[i][j] = int(haversine_km(points[i], points[j]) * DETOUR / AVG_KMH * 3600)
    return m


_cache: dict = {}


def _road_matrix(points: list[Point]) -> Optional[list[list[int]]]:
    """Travel seconds between all points by road, from OSRM. None if unavailable."""
    if not OSRM_URL:
        return None
    key = tuple(points)
    if key in _cache:
        return _cache[key]
    coords = ";".join(f"{lng:.6f},{lat:.6f}" for lat, lng in points)
    url = f"{OSRM_URL.rstrip('/')}/table/v1/driving/{coords}?annotations=duration"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Ksheeramruth/1.0"})
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.load(resp)
        if data.get("code") != "Ok":
            return None
        matrix = [[int(v) if v is not None else UNREACHABLE for v in row] for row in data["durations"]]
        if len(matrix) != len(points):
            return None
    except Exception:
        return None
    if len(_cache) > 200:
        _cache.clear()
    _cache[key] = matrix
    return matrix


def _solve_ortools(m: list[list[int]], n: int, off: int) -> Optional[list[int]]:
    # Node 0 = start (real, or a free dummy), 1..n = stops, n+1 = free dummy end.
    size = n + 2
    cost = [[0] * size for _ in range(size)]
    for i in range(n):
        for j in range(n):
            cost[1 + i][1 + j] = m[off + i][off + j]
        if off:
            cost[0][1 + i] = m[0][off + i]
    manager = pywrapcp.RoutingIndexManager(size, 1, [0], [size - 1])
    routing = pywrapcp.RoutingModel(manager)
    cb = routing.RegisterTransitCallback(lambda a, b: cost[manager.IndexToNode(a)][manager.IndexToNode(b)])
    routing.SetArcCostEvaluatorOfAllVehicles(cb)
    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    params.time_limit.seconds = 1 if n <= 25 else 3
    solution = routing.SolveWithParameters(params)
    if not solution:
        return None
    order, idx = [], routing.Start(0)
    while not routing.IsEnd(idx):
        node = manager.IndexToNode(idx)
        if 1 <= node <= n:
            order.append(node - 1)
        idx = solution.Value(routing.NextVar(idx))
    return order if len(order) == n else None


def _solve_builtin(m: list[list[int]], n: int, off: int) -> list[int]:
    def c(a: int, b: int) -> int:
        return m[off + a][off + b]

    def total(path: list[int]) -> int:
        t = sum(c(path[k], path[k + 1]) for k in range(len(path) - 1))
        return t + (m[0][off + path[0]] if off else 0)

    def nearest(first: int) -> list[int]:
        left = set(range(n))
        left.remove(first)
        path = [first]
        while left:
            nxt = min(left, key=lambda x: c(path[-1], x))
            path.append(nxt)
            left.remove(nxt)
        return path

    firsts = [min(range(n), key=lambda x: m[0][off + x])] if off else range(n)
    best = min((nearest(f) for f in firsts), key=total)
    best_cost, improved = total(best), True
    while improved:  # 2-opt: reverse a stretch of the route whenever that makes it shorter
        improved = False
        for i in range(n - 1):
            for j in range(i + 1, n):
                cand = best[:i] + best[i:j + 1][::-1] + best[j + 1:]
                cand_cost = total(cand)
                if cand_cost < best_cost:
                    best, best_cost, improved = cand, cand_cost, True
    return best


def plan(stops: list[Point], start: Optional[Point] = None) -> dict:
    """Order `stops` for one partner. Returns indices into `stops` in visiting order.

    `start` is where the partner is (or the dairy). Without it the route may begin anywhere.
    """
    n = len(stops)
    if n == 0:
        return {"order": [], "method": "none", "distances": "none"}
    points = ([start] if start else []) + list(stops)
    matrix = _road_matrix(points)
    distances = "road"
    if matrix is None:
        matrix, distances = _straight_matrix(points), "straight-line"
    off = 1 if start else 0

    order, method = None, "built-in"
    if n == 1:
        order = [0]
    elif HAVE_ORTOOLS:
        try:
            order, method = _solve_ortools(matrix, n, off), "ortools"
        except Exception:
            order = None
    if order is None:
        order, method = _solve_builtin(matrix, n, off), "built-in"
    return {"order": order, "method": method, "distances": distances}
