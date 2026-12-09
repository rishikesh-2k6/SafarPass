import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:mobile_app/utils/bus_motion.dart';
import 'package:mobile_app/utils/route_helpers.dart';
import 'package:mobile_app/utils/route_progress.dart';

// Four stops about 1.1 km apart going north
const List<BusStopPoint> stops = [
  BusStopPoint(order: 1, name: 'A', lat: 16.40, lng: 80.50),
  BusStopPoint(order: 2, name: 'B', lat: 16.41, lng: 80.50),
  BusStopPoint(order: 3, name: 'C', lat: 16.42, lng: 80.50),
  BusStopPoint(order: 4, name: 'Campus', lat: 16.43, lng: 80.50),
];
final List<LatLng> route = [
  for (double lat = 16.40; lat <= 16.4301; lat += 0.001) LatLng(lat, 80.50),
];

void main() {
  test('next stop, stops away, distance and ETA to the target stop', () {
    final p = computeRouteProgress(
      route: route,
      stops: stops,
      bus: const LatLng(16.405, 80.50),
      target: stops[2],
      speedKmh: 30,
    );
    expect(p.nextStop?.name, 'B');
    expect(p.nextStopIndex, 1);
    expect(p.stopsAway, 2);
    expect(p.metersToTarget, closeTo(1668, 30)); // 0.015 deg of latitude
    expect(p.etaMinutes, 4); // 1.67 km at 30 km/h = 3.3 min, rounded up
    expect(p.targetPassed, isFalse);
    expect(p.ahead.first, const LatLng(16.405, 80.50));
  });

  test('a stopped bus uses a typical speed instead of an endless ETA', () {
    final p = computeRouteProgress(
      route: route,
      stops: stops,
      bus: const LatLng(16.405, 80.50),
      target: stops[3],
      speedKmh: 0,
    );
    expect(p.etaMinutes, 9); // 2.78 km at 20 km/h = 8.3 min, rounded up
  });

  test('a stop the bus already passed is reported as passed', () {
    final p = computeRouteProgress(
      route: route,
      stops: stops,
      bus: const LatLng(16.425, 80.50),
      target: stops[1],
    );
    expect(p.targetPassed, isTrue);
    expect(p.etaMinutes, isNull);
  });

  test('a stop far from this route gets no arrival time', () {
    final p = computeRouteProgress(
      route: route,
      stops: stops,
      bus: const LatLng(16.405, 80.50),
      target: const BusStopPoint(order: 0, name: 'Elsewhere', lat: 16.41, lng: 80.60),
    );
    expect(p.etaMinutes, isNull);
    expect(p.nextStop?.name, 'B');
  });

  test('saved stops swap on trips home', () {
    final home = stops[0];
    final campus = stops[3];
    BusStopPoint? t(String dir, bool onBoard) => viewerTargetStop(
        pickup: home, drop: campus, tripDirection: dir, onBoard: onBoard);
    expect(t('to_campus', false), home);
    expect(t('to_campus', true), campus);
    expect(t('to_home', false), campus);
    expect(t('to_home', true), home);
  });

  testWidgets('bus glides between fixes and snaps on large jumps', (tester) async {
    DateTime fakeNow = DateTime(2026);
    final motion = BusMotion(
      vsync: const TestVSync(),
      initial: const LatLng(16.40, 80.50),
      clock: () => fakeNow,
    );
    motion.moveTo(const LatLng(16.40, 80.50), 0); // first fix snaps
    await tester.pump(const Duration(seconds: 3));
    fakeNow = fakeNow.add(const Duration(seconds: 3));
    motion.moveTo(const LatLng(16.401, 80.50), 90); // ~111 m, glides over ~3 s
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 1500));
    final mid = motion.pose.value;
    expect(mid.position.latitude, greaterThan(16.4002));
    expect(mid.position.latitude, lessThan(16.4009));
    expect(mid.heading, closeTo(45, 10));
    await tester.pump(const Duration(seconds: 3));
    expect(motion.pose.value.position.latitude, closeTo(16.401, 1e-9));

    motion.moveTo(const LatLng(16.50, 80.50), 0); // 11 km: snap, no slide across the map
    expect(motion.pose.value.position.latitude, closeTo(16.50, 1e-9));
    motion.dispose();
  });

  test('saved stop JSON parses, and bad JSON is ignored', () {
    expect(parseStopPoint('{"name":"Benz","lat":16.5,"lng":80.6}')?.name, 'Benz');
    expect(parseStopPoint('not json'), isNull);
    expect(parseStopPoint(null), isNull);
  });
}

