import 'package:flutter/animation.dart';
import 'package:flutter/foundation.dart';
import 'package:latlong2/latlong.dart';

/// Where the bus marker is drawn right now, and which way it points.
class BusPose {
  final LatLng position;

  /// Degrees clockwise from north.
  final double heading;

  const BusPose(this.position, this.heading);
}

/// Glides the bus marker between GPS fixes instead of jumping, the way delivery
/// tracking maps do. Each fix starts a glide that lasts about as long as the gap
/// since the previous fix, so the bus keeps moving until the next one arrives.
class BusMotion {
  BusMotion({
    required TickerProvider vsync,
    required LatLng initial,
    double heading = 0,
    DateTime Function()? clock,
  })  : _clock = clock ?? DateTime.now,
        pose = ValueNotifier<BusPose>(BusPose(initial, heading)),
        _controller = AnimationController(vsync: vsync) {
    _from = pose.value;
    _to = pose.value;
    _controller.addListener(_tick);
  }

  /// Rebuild only the marker layer from this, not the whole screen.
  final ValueNotifier<BusPose> pose;
  final AnimationController _controller;
  final DateTime Function() _clock;
  late BusPose _from;
  late BusPose _to;
  DateTime? _lastFix;

  /// Jumps larger than this (first fix, GPS loss, switching bus) snap instead of sliding.
  static const double snapMeters = 2000;

  void moveTo(LatLng target, double heading) {
    final DateTime now = _clock();
    final Duration gap =
        _lastFix == null ? Duration.zero : now.difference(_lastFix!);
    _lastFix = now;

    final double meters =
        const Distance().as(LengthUnit.Meter, pose.value.position, target);
    _from = pose.value;
    _to = BusPose(target, meters < 3 ? pose.value.heading : heading);

    if (gap == Duration.zero || meters > snapMeters) {
      _controller.stop();
      pose.value = _to;
      return;
    }
    _controller.duration =
        Duration(milliseconds: gap.inMilliseconds.clamp(600, 5000));
    _controller.forward(from: 0);
  }

  void _tick() {
    final double t = _controller.value;
    final double lat = _from.position.latitude +
        (_to.position.latitude - _from.position.latitude) * t;
    final double lng = _from.position.longitude +
        (_to.position.longitude - _from.position.longitude) * t;
    // Turn the shorter way round (350° to 10° is +20°, not -340°)
    final double turn = ((_to.heading - _from.heading + 540) % 360) - 180;
    pose.value = BusPose(LatLng(lat, lng), (_from.heading + turn * t) % 360);
  }

  void dispose() {
    _controller.dispose();
    pose.dispose();
  }
}
