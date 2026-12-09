import 'dart:convert';
import 'package:latlong2/latlong.dart';
import 'route_helpers.dart';

/// Parses a saved stop (JSON {name, lat, lng}).
BusStopPoint? parseStopPoint(String? raw) {
  if (raw == null || raw.isEmpty) return null;
  try {
    final dynamic m = jsonDecode(raw);
    if (m is! Map) return null;
    final double? lat = (m['lat'] as num?)?.toDouble();
    final double? lng = (m['lng'] as num?)?.toDouble();
    if (lat == null || lng == null) return null;
    return BusStopPoint(order: 0, name: (m['name'] as String?) ?? 'Stop', lat: lat, lng: lng);
  } catch (_) {
    return null;
  }
}

/// The stop a passenger is waiting at, or heading to once on board.
/// Saved stops follow the route to campus (pickup = home side, drop = campus side),
/// so trips home swap them.
BusStopPoint? viewerTargetStop({
  required BusStopPoint? pickup,
  required BusStopPoint? drop,
  required String? tripDirection,
  required bool onBoard,
}) {
  final bool toCampus = tripDirection != 'to_home';
  if (toCampus) return onBoard ? drop : pickup;
  return onBoard ? pickup : drop;
}

/// Where the bus is along its route, relative to one stop the viewer cares about.
class RouteProgress {
  /// Next stop the bus has not reached yet.
  final BusStopPoint? nextStop;

  /// Index into the route's stops of [nextStop]; earlier stops count as passed.
  final int nextStopIndex;

  /// Stops still to come before (and including) the target stop.
  final int? stopsAway;

  /// Distance along the route from the bus to the target stop.
  final double? metersToTarget;
  final int? etaMinutes;

  /// The bus has already gone past the target stop.
  final bool targetPassed;

  /// Route from the bus to the target stop (or to the end), for highlighting.
  final List<LatLng> ahead;

  const RouteProgress({
    required this.nextStop,
    required this.nextStopIndex,
    required this.ahead,
    this.stopsAway,
    this.metersToTarget,
    this.etaMinutes,
    this.targetPassed = false,
  });
}

const Distance _distance = Distance();

int _nearestIndex(List<LatLng> line, LatLng p) {
  int best = 0;
  double bestMeters = double.infinity;
  for (int i = 0; i < line.length; i++) {
    final double m = _distance.as(LengthUnit.Meter, line[i], p);
    if (m < bestMeters) {
      bestMeters = m;
      best = i;
    }
  }
  return best;
}

/// Works out next stop, stops remaining, distance and arrival time along the route.
/// [speedKmh] should be a smoothed recent speed; slow or stopped buses fall back to
/// a typical city speed so the estimate does not jump to "never".
RouteProgress computeRouteProgress({
  required List<LatLng> route,
  required List<BusStopPoint> stops,
  required LatLng bus,
  BusStopPoint? target,
  double speedKmh = 0,
}) {
  final List<LatLng> line = route.length >= 2
      ? route
      : stops.map((s) => LatLng(s.lat, s.lng)).toList();
  if (line.length < 2) {
    return const RouteProgress(nextStop: null, nextStopIndex: 0, ahead: []);
  }

  // Distance along the route to each vertex
  final List<double> along = List<double>.filled(line.length, 0);
  for (int i = 1; i < line.length; i++) {
    along[i] = along[i - 1] + _distance.as(LengthUnit.Meter, line[i - 1], line[i]);
  }

  final int busIdx = _nearestIndex(line, bus);
  final List<int> stopIdx =
      stops.map((s) => _nearestIndex(line, LatLng(s.lat, s.lng))).toList();

  // Next stop: first one ahead of the bus that it is not already standing at
  int next = stops.length;
  for (int i = 0; i < stops.length; i++) {
    final double metersFromBus = _distance.as(
      LengthUnit.Meter,
      bus,
      LatLng(stops[i].lat, stops[i].lng),
    );
    if (stopIdx[i] > busIdx || (stopIdx[i] == busIdx && metersFromBus > 40)) {
      next = i;
      break;
    }
  }
  final BusStopPoint? nextStop = next < stops.length ? stops[next] : null;

  int endIdx = line.length - 1;
  int? stopsAway;
  double? metersToTarget;
  int? etaMinutes;
  bool targetPassed = false;

  // A stop far from this route (e.g. riding another bus) has no meaningful arrival time
  BusStopPoint? onRoute = target;
  if (target != null) {
    final int i = _nearestIndex(line, LatLng(target.lat, target.lng));
    if (_distance.as(LengthUnit.Meter, line[i], LatLng(target.lat, target.lng)) > 300) {
      onRoute = null;
    }
  }

  if (onRoute != null) {
    final BusStopPoint target = onRoute;
    final int targetIdx = _nearestIndex(line, LatLng(target.lat, target.lng));
    final double metersFromBus = _distance.as(
      LengthUnit.Meter,
      bus,
      LatLng(target.lat, target.lng),
    );
    if (targetIdx < busIdx && metersFromBus > 60) {
      targetPassed = true;
    } else {
      endIdx = targetIdx;
      metersToTarget = (along[targetIdx] - along[busIdx]).abs() +
          _distance.as(LengthUnit.Meter, bus, line[busIdx]);
      stopsAway = stopIdx.where((i) => i > busIdx && i <= targetIdx).length;
      // Typical city bus speed when stopped or crawling
      final double kmh = speedKmh >= 12 ? speedKmh : 20;
      etaMinutes = (metersToTarget / 1000 / kmh * 60).ceil();
    }
  }

  final List<LatLng> ahead = [
    bus,
    if (endIdx > busIdx) ...line.sublist(busIdx + 1, endIdx + 1),
  ];

  return RouteProgress(
    nextStop: nextStop,
    nextStopIndex: next,
    ahead: ahead,
    stopsAway: stopsAway,
    metersToTarget: metersToTarget,
    etaMinutes: etaMinutes,
    targetPassed: targetPassed,
  );
}

/// "850 m" or "2.1 km".
String formatMeters(double meters) =>
    meters < 1000 ? '${(meters / 10).round() * 10} m' : '${(meters / 1000).toStringAsFixed(1)} km';
