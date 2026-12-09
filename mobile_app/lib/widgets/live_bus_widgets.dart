import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../utils/route_helpers.dart';
import '../utils/route_progress.dart';

/// Bus marker with a pointer that turns with the bus's direction of travel.
class BusHeadingMarker extends StatelessWidget {
  final double heading;

  const BusHeadingMarker({super.key, required this.heading});

  @override
  Widget build(BuildContext context) {
    return Stack(
      alignment: Alignment.center,
      children: [
        // Pointer ring, rotated to the heading
        Transform.rotate(
          angle: heading * math.pi / 180,
          child: const SizedBox(
            width: 56,
            height: 56,
            child: Align(
              alignment: Alignment.topCenter,
              child: Icon(Icons.navigation_rounded, size: 18, color: Color(0xFF065F46)),
            ),
          ),
        ),
        Container(
          width: 38,
          height: 38,
          decoration: BoxDecoration(
            color: const Color(0xFF10B981),
            shape: BoxShape.circle,
            border: Border.all(color: Colors.white, width: 3),
            boxShadow: [
              BoxShadow(
                color: const Color(0xFF10B981).withValues(alpha: 0.4),
                blurRadius: 8,
                spreadRadius: 2,
              ),
            ],
          ),
          child: const Icon(Icons.directions_bus_rounded, color: Colors.white, size: 22),
        ),
      ],
    );
  }
}

/// "Arriving in 6 min · 2.1 km", next stop, and a strip of the route's stops.
class ArrivalCard extends StatelessWidget {
  final RouteProgress progress;
  final List<BusStopPoint> stops;

  /// The stop this viewer cares about (their boarding or drop-off stop), if known.
  final BusStopPoint? target;

  /// Phrase for the target, e.g. "your stop" or "Jaya's stop".
  final String targetLabel;
  final bool onBoard;

  const ArrivalCard({
    super.key,
    required this.progress,
    required this.stops,
    required this.target,
    required this.targetLabel,
    required this.onBoard,
  });

  @override
  Widget build(BuildContext context) {
    final String headline;
    final String? detail;
    if (target != null && progress.targetPassed) {
      headline = onBoard ? 'Past ${target!.name}' : 'Bus has passed ${target!.name}';
      detail = null;
    } else if (target != null && progress.etaMinutes != null) {
      final int mins = progress.etaMinutes!;
      final String when = mins <= 1 ? 'about 1 min' : '$mins min';
      headline = onBoard ? 'Reaching ${target!.name} in $when' : 'Arriving at $targetLabel in $when';
      final List<String> bits = [
        if (progress.metersToTarget != null) formatMeters(progress.metersToTarget!),
        if (progress.stopsAway != null)
          progress.stopsAway == 0
              ? 'next stop'
              : '${progress.stopsAway} ${progress.stopsAway == 1 ? 'stop' : 'stops'} away',
      ];
      detail = bits.join(' · ');
    } else {
      headline = progress.nextStop != null ? 'Next stop: ${progress.nextStop!.name}' : 'Approaching the last stop';
      detail = target == null ? 'Set your stops with the transport office to see arrival times' : null;
    }

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFE2E8F0)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.schedule_rounded, size: 18, color: Color(0xFF059669)),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  headline,
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                    color: Color(0xFF0F172A),
                  ),
                ),
              ),
            ],
          ),
          if (detail != null && detail.isNotEmpty) ...[
            const SizedBox(height: 2),
            Padding(
              padding: const EdgeInsets.only(left: 26),
              child: Text(detail, style: const TextStyle(fontSize: 12, color: Color(0xFF64748B))),
            ),
          ],
          if (progress.nextStop != null && target != null && !progress.targetPassed) ...[
            const SizedBox(height: 2),
            Padding(
              padding: const EdgeInsets.only(left: 26),
              child: Text(
                'Next stop: ${progress.nextStop!.name}',
                style: const TextStyle(fontSize: 12, color: Color(0xFF64748B)),
              ),
            ),
          ],
          if (stops.length >= 2) ...[
            const SizedBox(height: 10),
            SizedBox(
              height: 30,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: stops.length,
                separatorBuilder: (_, _) => const Center(
                  child: Icon(Icons.chevron_right_rounded, size: 16, color: Color(0xFFCBD5E1)),
                ),
                itemBuilder: (_, i) => _stopChip(i),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _stopChip(int i) {
    final BusStopPoint s = stops[i];
    final bool passed = i < progress.nextStopIndex;
    final bool isNext = i == progress.nextStopIndex;
    final bool isTarget = target != null && s.name == target!.name;
    final Color bg = isTarget
        ? const Color(0xFF2563EB)
        : isNext
            ? const Color(0xFF10B981)
            : passed
                ? const Color(0xFFF1F5F9)
                : const Color(0xFFF8FAFC);
    final Color fg = isTarget || isNext ? Colors.white : (passed ? const Color(0xFF94A3B8) : const Color(0xFF334155));
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(15),
        border: Border.all(color: isTarget || isNext ? bg : const Color(0xFFE2E8F0)),
      ),
      child: Text(
        s.name,
        style: TextStyle(
          fontSize: 11,
          fontWeight: isTarget || isNext ? FontWeight.w700 : FontWeight.w500,
          color: fg,
          decoration: passed && !isTarget ? TextDecoration.lineThrough : null,
        ),
      ),
    );
  }
}
