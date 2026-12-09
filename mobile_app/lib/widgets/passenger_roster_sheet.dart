import 'package:flutter/material.dart';
import '../services/driver_telemetry_service.dart';
import '../theme/app_theme.dart';

/// Driver's passenger list for the active trip, with manual on/off marking
/// for passengers whose phone is dead, offline, or who forgot to scan.
class PassengerRosterSheet extends StatefulWidget {
  final DriverTelemetryService service;

  const PassengerRosterSheet({super.key, required this.service});

  static Future<void> show(BuildContext context, DriverTelemetryService service) {
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (_) => PassengerRosterSheet(service: service),
    );
  }

  @override
  State<PassengerRosterSheet> createState() => _PassengerRosterSheetState();
}

class _PassengerRosterSheetState extends State<PassengerRosterSheet> {
  List<RosterPassenger>? _passengers;
  String? _error;
  final Set<String> _busy = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final list = await widget.service.fetchRoster();
      if (mounted) {
        setState(() {
          _passengers = list;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _mark(RosterPassenger p, {required bool on}) async {
    setState(() => _busy.add(p.loginId));
    String message;
    try {
      message = await widget.service.markPassenger(p.loginId, on: on);
    } catch (e) {
      message = '$e';
    }
    if (!mounted) return;
    setState(() => _busy.remove(p.loginId));
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final list = _passengers;
    final onBoard = list?.where((p) => p.status == 'on_board').toList() ?? [];
    final waiting = list?.where((p) => p.status == 'waiting').toList() ?? [];
    final gotOff = list?.where((p) => p.status == 'got_off').toList() ?? [];

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (context, controller) => Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 12, 8),
            child: Row(
              children: [
                const Expanded(
                  child: Text(
                    'Passengers',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                  ),
                ),
                IconButton(
                  tooltip: 'Refresh',
                  onPressed: _load,
                  icon: const Icon(Icons.refresh_rounded),
                ),
              ],
            ),
          ),
          Expanded(
            child: _error != null
                ? Center(child: Text('Could not load passengers: $_error'))
                : list == null
                    ? const Center(child: CircularProgressIndicator())
                    : ListView(
                        controller: controller,
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
                        children: [
                          _section('On board (${onBoard.length})', onBoard),
                          _section('Waiting (${waiting.length})', waiting),
                          _section('Got off (${gotOff.length})', gotOff),
                        ],
                      ),
          ),
        ],
      ),
    );
  }

  Widget _section(String title, List<RosterPassenger> people) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 12, bottom: 6),
          child: Text(
            title,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w800,
              color: AppColors.muted,
              letterSpacing: 0.4,
            ),
          ),
        ),
        if (people.isEmpty)
          const Padding(
            padding: EdgeInsets.only(bottom: 4),
            child: Text('None', style: TextStyle(fontSize: 12, color: AppColors.faint)),
          ),
        for (final p in people) _row(p),
      ],
    );
  }

  Widget _row(RosterPassenger p) {
    final bool busy = _busy.contains(p.loginId);
    final String detail = switch (p.status) {
      'on_board' => 'Got on${p.boardStopName != null ? ' at ${p.boardStopName}' : ''}',
      'got_off' =>
        'Got off${p.alightStopName != null ? ' at ${p.alightStopName}' : ''}',
      _ => [p.pickupStop, p.dropStop].whereType<String>().join(' → '),
    };
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
      decoration: BoxDecoration(
        color: AppColors.page,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.hairline),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${p.fullName}${p.isGuest ? '  (guest)' : ''}',
                  style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                ),
                if (detail.isNotEmpty)
                  Text(detail, style: const TextStyle(fontSize: 12, color: AppColors.muted)),
              ],
            ),
          ),
          if (busy)
            const Padding(
              padding: EdgeInsets.all(10),
              child: SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            )
          else if (p.status == 'on_board')
            TextButton(
              onPressed: () => _mark(p, on: false),
              child: const Text('Mark off'),
            )
          else
            TextButton(
              onPressed: () => _mark(p, on: true),
              child: const Text('Mark on board'),
            ),
        ],
      ),
    );
  }
}
