import '../widgets/passenger_roster_sheet.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:geolocator/geolocator.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:wakelock_plus/wakelock_plus.dart';
import '../models/user_session.dart';
import '../services/driver_telemetry_service.dart';
import '../services/emergency_buzzer_service.dart';
import '../utils/route_helpers.dart';
import '../widgets/change_pin_dialog.dart';

class DriverScreen extends StatefulWidget {
  final UserSession session;

  const DriverScreen({super.key, required this.session});

  @override
  State<DriverScreen> createState() => _DriverScreenState();
}

class _DriverScreenState extends State<DriverScreen> {
  late final DriverTelemetryService _telemetryService;
  final FlutterTts _flutterTts = FlutterTts();
  late final TextEditingController _destinationController;

  bool _isTripActive = false;
  bool _isLoading = false;
  String _tripDirection =
      DateTime.now().hour < 12 ? 'to_campus' : 'to_home';
  String _currentQrPayload = '';
  String _currentDestination = '';
  String? _activeEmergencyBanner;
  int _boardedCount = 0;
  int _previousBoardedCount = 0;

  StreamSubscription<String>? _qrSub;
  StreamSubscription<int>? _boardedSub;
  StreamSubscription<bool>? _tripStateSub;
  StreamSubscription<String>? _destSub;
  StreamSubscription<({String alertId, String target, String message})>?
      _buzzerSub;

  @override
  void initState() {
    super.initState();
    _telemetryService = DriverTelemetryService(session: widget.session);
    _currentDestination = widget.session.destination ?? '';
    _destinationController = TextEditingController(text: _currentDestination);
    _initWakelockAndTts();
    _setupListeners();
  }

  Future<void> _initWakelockAndTts() async {
    try {
      await WakelockPlus.enable();
    } catch (e) {
      debugPrint('Error enabling wakelock: $e');
    }

    try {
      await _flutterTts.setLanguage('en-US');
      await _flutterTts.setSpeechRate(0.5);
      await _flutterTts.setVolume(1.0);
      await _flutterTts.setPitch(1.0);
    } catch (e) {
      debugPrint('Error setting up TTS: $e');
    }
  }

  void _setupListeners() {
    _qrSub = _telemetryService.qrStream.listen((payload) {
      if (mounted) {
        setState(() {
          _currentQrPayload = payload;
        });
      }
    });

    _boardedSub = _telemetryService.boardedCountStream.listen((count) {
      if (mounted) {
        if (count != _previousBoardedCount) {
          _speakOnBoard(count, gotOn: count > _previousBoardedCount);
        }
        setState(() {
          _previousBoardedCount = count;
          _boardedCount = count;
        });
      }
    });

    _destSub = _telemetryService.destinationStream.listen((dest) {
      if (mounted) {
        setState(() {
          _currentDestination = dest;
          _destinationController.text = dest;
        });
      }
    });

    _buzzerSub = _telemetryService.buzzerStream.listen((alert) {
      EmergencyBuzzerService.instance.triggerForAlert(alert.alertId);
      if (mounted) {
        setState(() {
          _activeEmergencyBanner = alert.message;
        });
      }
    });

    _tripStateSub = _telemetryService.tripStateStream.listen((isActive) {
      if (mounted) {
        final bool wasActive = _isTripActive;
        setState(() {
          _isTripActive = isActive;
          if (!isActive) {
            _currentQrPayload = '';
          }
        });
        if (wasActive && !isActive) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              backgroundColor: Color(0xFF0F172A),
              content: Text('Trip concluded by fleet dispatch.'),
            ),
          );
        }
      }
    });
  }

  Future<void> _speakOnBoard(int count, {required bool gotOn}) async {
    try {
      await _flutterTts.speak(
        gotOn ? 'Boarded. $count on board' : 'Got off. $count on board',
      );
    } catch (e) {
      debugPrint('TTS speak error: $e');
    }
  }

  Future<void> _handleStartTrip() async {
    setState(() {
      _isLoading = true;
    });

    try {
      final String destText = _destinationController.text.trim();
      await _telemetryService.startTrip(
        destination: destText,
        tripDirection: _tripDirection,
      );
      if (mounted) {
        setState(() {
          _isTripActive = true;
          _tripDirection = _telemetryService.tripDirection;
          _currentQrPayload = _telemetryService.currentQrPayload;
          _currentDestination = _telemetryService.currentDestination;
          _boardedCount = _telemetryService.boardedCount;
          _previousBoardedCount = _boardedCount;
        });
      }
    } catch (e) {
      if (mounted) {
        _showLocationSettingsFallback(e.toString());
      }
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
        });
      }
    }
  }

  String _formatClockTime(DateTime dt) {
    final DateTime local = dt.toLocal();
    final int hour = local.hour > 12
        ? local.hour - 12
        : (local.hour == 0 ? 12 : local.hour);
    final String period = local.hour >= 12 ? 'PM' : 'AM';
    final String minute = local.minute.toString().padLeft(2, '0');
    return '$hour:$minute $period';
  }

  Future<void> _handleEditDestination() async {
    final controller = TextEditingController(text: _currentDestination);
    final String? nextDest = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Update Bus Destination'),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: const InputDecoration(
            labelText: 'Destination',
            hintText: 'e.g. Main Campus Gate / City Center',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF10B981),
              foregroundColor: Colors.white,
            ),
            onPressed: () => Navigator.pop(ctx, controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    controller.dispose();

    if (nextDest == null || nextDest.isEmpty) return;

    try {
      await _telemetryService.updateDestination(nextDest);
      if (mounted) {
        setState(() {
          _currentDestination = _telemetryService.currentDestination;
          _destinationController.text = _currentDestination;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            backgroundColor: const Color(0xFF10B981),
            content: Text('Destination updated to "$nextDest"'),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to update destination: $e')),
        );
      }
    }
  }

  void _showLocationSettingsFallback(String errorMsg) {
    final bool isLocationError = errorMsg.toLowerCase().contains('location') ||
        errorMsg.toLowerCase().contains('permission') ||
        errorMsg.toLowerCase().contains('gps');

    if (isLocationError) {
      showDialog(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Row(
            children: [
              Icon(Icons.location_off_rounded, color: Colors.amber, size: 28),
              SizedBox(width: 8),
              Text('Location Required'),
            ],
          ),
          content: Text(
            '$errorMsg\n\nPlease grant location permissions and enable device GPS to broadcast live telemetry.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancel'),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF10B981),
                foregroundColor: Colors.white,
              ),
              onPressed: () async {
                Navigator.pop(ctx);
                await Geolocator.openAppSettings();
                await Geolocator.openLocationSettings();
              },
              child: const Text('Open Settings'),
            ),
          ],
        ),
      );
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          backgroundColor: const Color(0xFFEF4444),
          content: Text('Failed to start trip: $errorMsg'),
        ),
      );
    }
  }

  Future<void> _handleEndTrip() async {
    // Show who is still on board, so the driver can get them scanned off first
    List<RosterPassenger> stillOnBoard = [];
    try {
      stillOnBoard = (await _telemetryService.fetchRoster())
          .where((p) => p.status == 'on_board')
          .toList();
    } catch (_) {
      // List unavailable offline; ending still works
    }
    if (!mounted) return;
    final bool homeTrip = _telemetryService.tripDirection == 'to_home';

    final String? choice = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('End Trip?'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (stillOnBoard.isEmpty)
                const Text('Everyone has got off. GPS and the QR code will stop.')
              else ...[
                Text(
                  '${stillOnBoard.length} still on board:',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 6),
                for (final p in stillOnBoard.take(8))
                  Text('• ${p.fullName}', style: const TextStyle(fontSize: 13)),
                if (stillOnBoard.length > 8)
                  Text('• and ${stillOnBoard.length - 8} more',
                      style: const TextStyle(fontSize: 13)),
                const SizedBox(height: 10),
                Text(
                  homeTrip
                      ? 'If you end now they are dropped here and flagged "Missed scan-off".'
                      : 'If you end now they are dropped here, at the end of the trip.',
                  style: const TextStyle(fontSize: 12, color: Color(0xFFB45309)),
                ),
              ],
              const SizedBox(height: 10),
              const Text(
                'Bus broken down? Use "Breakdown": passengers are dropped here and board the replacement bus.',
                style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          if (stillOnBoard.isNotEmpty)
            TextButton(
              onPressed: () => Navigator.pop(ctx, 'review'),
              child: const Text('Review passengers'),
            ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, 'breakdown'),
            child: const Text('Breakdown'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFFEF4444),
              foregroundColor: Colors.white,
            ),
            onPressed: () => Navigator.pop(ctx, 'end'),
            child: const Text('End Trip'),
          ),
        ],
      ),
    );

    if (!mounted || choice == null) return;
    if (choice == 'review') {
      await PassengerRosterSheet.show(context, _telemetryService);
      return;
    }

    setState(() {
      _isLoading = true;
    });

    try {
      await _telemetryService.endTrip(breakdown: choice == 'breakdown');
      if (mounted) {
        setState(() {
          _isTripActive = false;
          _currentQrPayload = '';
          _boardedCount = 0;
          _previousBoardedCount = 0;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            backgroundColor: Color(0xFF10B981),
            content: Text('Trip completed successfully.'),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Error ending trip: $e')),
        );
      }
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
        });
      }
    }
  }

  Future<void> _handleLogout() async {
    if (_isTripActive) {
      final bool? confirm = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Active Trip Running'),
          content: const Text(
            'Logging out will end the active trip and stop GPS broadcasting. Continue?',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Stay'),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFFEF4444),
                foregroundColor: Colors.white,
              ),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('End Trip & Logout'),
            ),
          ],
        ),
      );
      if (confirm != true) return;
      try {
        await _telemetryService.endTrip();
      } catch (e) {
        // Stay signed in so the trip is not left running unseen
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('Could not end the trip: $e')),
          );
        }
        return;
      }
    }
    if (mounted) {
      Navigator.pop(context);
    }
  }

  Future<void> _handleTriggerSos() async {
    final String? category = await showSosCategoryPickerDialog(
      context,
      title: 'Trigger Emergency SOS',
      subtitle:
          'Select the emergency category. Alerts & buzzer will notify Admin Dispatch and boarded Passengers.',
    );

    if (category == null) return;

    try {
      await _telemetryService.triggerSos(category: category);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            backgroundColor: const Color(0xFFB45309),
            duration: const Duration(seconds: 4),
            content: Text(
              'EMERGENCY SOS ($category) SENT! Passengers & Admin notified.',
            ),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to trigger SOS: $e')),
        );
      }
    }
  }

  @override
  void dispose() {
    _qrSub?.cancel();
    _boardedSub?.cancel();
    _tripStateSub?.cancel();
    _destSub?.cancel();
    _buzzerSub?.cancel();
    EmergencyBuzzerService.instance.stopBuzzer();
    _destinationController.dispose();
    _telemetryService.dispose();
    _flutterTts.stop();
    try {
      WakelockPlus.disable();
    } catch (_) {}
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final String busId = widget.session.assignedBusId;
    final String driverLabel =
        '${widget.session.loginId} • ${widget.session.fullName}';

    return Scaffold(
      backgroundColor: const Color(0xFFF8FAFC),
      appBar: AppBar(
        elevation: 0,
        backgroundColor: Colors.white,
        foregroundColor: const Color(0xFF0F172A),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: const Color(0xFF10B981).withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: const Color(0xFF10B981).withValues(alpha: 0.4),
                ),
              ),
              child: Text(
                busId,
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w800,
                  color: Color(0xFF065F46),
                  letterSpacing: 0.5,
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Driver Console',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                  ),
                  Text(
                    driverLabel,
                    overflow: TextOverflow.ellipsis,
                    style:
                        const TextStyle(fontSize: 11, color: Color(0xFF64748B)),
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Change PIN',
            icon: const Icon(Icons.lock_reset_rounded,
                color: Color(0xFF64748B), size: 21),
            onPressed: () => showChangePinDialog(
              context,
              sessionToken: widget.session.sessionToken,
            ),
          ),
          IconButton(
            tooltip: 'Logout',
            icon: const Icon(Icons.logout_rounded,
                color: Color(0xFF64748B), size: 20),
            onPressed: _handleLogout,
          ),
        ],
      ),
      body: SafeArea(
        child: _isLoading
            ? const Center(
                child: CircularProgressIndicator(color: Color(0xFF10B981)),
              )
            : Column(
                children: [
                  if (_activeEmergencyBanner != null)
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 10),
                      color: const Color(0xFFDC2626),
                      child: Row(
                        children: [
                          const Icon(Icons.notifications_active_rounded,
                              color: Colors.white, size: 22),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              _activeEmergencyBanner!,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 12,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          TextButton(
                            style: TextButton.styleFrom(
                              backgroundColor: Colors.white,
                              foregroundColor: const Color(0xFF991B1B),
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 10, vertical: 4),
                            ),
                            onPressed: () {
                              EmergencyBuzzerService.instance.stopBuzzer();
                              setState(() => _activeEmergencyBanner = null);
                            },
                            child: const Text(
                              'Silence',
                              style: TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  Expanded(
                    child: _isTripActive
                        ? _buildActiveTripState()
                        : _buildIdleState(),
                  ),
                ],
              ),
      ),
    );
  }

  Widget _buildIdleState() {
    final String busId = widget.session.assignedBusId;
    final String routeName = widget.session.routeName;

    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 20.0),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 28),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: const Color(0xFFE2E8F0)),
                boxShadow: [
                  BoxShadow(
                    color: const Color(0xFF0F172A).withValues(alpha: 0.04),
                    blurRadius: 16,
                    offset: const Offset(0, 4),
                  ),
                ],
              ),
              child: Column(
                children: [
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                    decoration: BoxDecoration(
                      color: const Color(0xFFECFDF5),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: const Color(0xFF10B981).withValues(alpha: 0.3),
                      ),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 8,
                          height: 8,
                          decoration: const BoxDecoration(
                            color: Color(0xFF10B981),
                            shape: BoxShape.circle,
                          ),
                        ),
                        const SizedBox(width: 8),
                        const Text(
                          'Live GPS Ready',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.bold,
                            color: Color(0xFF065F46),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    routeName,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.w800,
                      color: Color(0xFF0F172A),
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Bus: $busId • ${widget.session.busCapacity} Seats',
                    style: const TextStyle(
                      fontSize: 12,
                      color: Color(0xFF64748B),
                    ),
                  ),
                  const SizedBox(height: 18),

                  // Trip Direction Selector (To Campus vs To Home)
                  Container(
                    padding: const EdgeInsets.all(4),
                    decoration: BoxDecoration(
                      color: const Color(0xFFF1F5F9),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: _buildDirectionOption(
                            label: 'To Campus',
                            icon: Icons.school_rounded,
                            isSelected: _tripDirection == 'to_campus',
                            onTap: () =>
                                setState(() => _tripDirection = 'to_campus'),
                          ),
                        ),
                        Expanded(
                          child: _buildDirectionOption(
                            label: 'To Home',
                            icon: Icons.home_rounded,
                            isSelected: _tripDirection == 'to_home',
                            onTap: () =>
                                setState(() => _tripDirection = 'to_home'),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),

                  // Destination Input before starting trip
                  TextField(
                    controller: _destinationController,
                    textInputAction: TextInputAction.done,
                    decoration: const InputDecoration(
                      prefixIcon: Icon(Icons.location_on_rounded,
                          size: 20, color: Color(0xFF10B981)),
                      labelText: 'Bus Destination',
                      hintText: 'e.g. Main Campus Gate / Vijayawada',
                      hintStyle:
                          TextStyle(fontSize: 13, color: Color(0xFF94A3B8)),
                    ),
                  ),
                  const SizedBox(height: 24),

                  Container(
                    width: 185,
                    height: 185,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      gradient: const LinearGradient(
                        colors: [Color(0xFF10B981), Color(0xFF059669)],
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                      ),
                      boxShadow: [
                        BoxShadow(
                          color:
                              const Color(0xFF10B981).withValues(alpha: 0.38),
                          blurRadius: 26,
                          spreadRadius: 4,
                          offset: const Offset(0, 8),
                        ),
                      ],
                    ),
                    child: Material(
                      color: Colors.transparent,
                      child: InkWell(
                        customBorder: const CircleBorder(),
                        onTap: _handleStartTrip,
                        child: const Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(
                              Icons.directions_bus_rounded,
                              size: 62,
                              color: Colors.white,
                            ),
                            SizedBox(height: 10),
                            Text(
                              'START TRIP',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 18,
                                fontWeight: FontWeight.w800,
                                letterSpacing: 1.2,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  if (_telemetryService.lastTripStartedAt != null &&
                      _telemetryService.lastTripEndedAt != null) ...[
                    const SizedBox(height: 18),
                    Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFF8FAFC),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: const Color(0xFFE2E8F0)),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const Icon(Icons.schedule_rounded,
                              size: 16, color: Color(0xFF059669)),
                          const SizedBox(width: 8),
                          Flexible(
                            child: Text(
                              'Last Trip (${_telemetryService.lastTripDirection == 'to_home' ? 'To Home' : 'To Campus'}) • Start: ${_formatClockTime(_telemetryService.lastTripStartedAt!)} • Stop: ${_formatClockTime(_telemetryService.lastTripEndedAt!)}',
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                                color: Color(0xFF334155),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 20),
                  Text(
                    'Tap to broadcast live telemetry & activate attendance',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 12,
                      color: Colors.grey.shade600,
                    ),
                  ),
                  const SizedBox(height: 10),
                  const Text(
                    'Tip: Set Android Battery Optimization to Unrestricted for VahanSync so live GPS and emergency buzzers never pause.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 10,
                      color: Color(0xFF94A3B8),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildActiveTripState() {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16.0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Top Status Strip
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: const Color(0xFFE2E8F0)),
              boxShadow: [
                BoxShadow(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.03),
                  blurRadius: 8,
                  offset: const Offset(0, 2),
                ),
              ],
            ),
            child: ValueListenableBuilder<String>(
              valueListenable: _telemetryService.gpsStatus,
              builder: (context, statusText, _) {
                final bool isLiveOk = statusText.contains('Live GPS');

                return Row(
                  children: [
                    Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(
                        color: isLiveOk
                            ? const Color(0xFF10B981)
                            : Colors.amber.shade700,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        statusText,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.bold,
                          color: isLiveOk
                              ? const Color(0xFF065F46)
                              : Colors.amber.shade900,
                        ),
                      ),
                    ),
                  ],
                );
              },
            ),
          ),
          const SizedBox(height: 10),

          // Trip Start Time & Direction Strip (Start time only; distance restricted to Admin)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: const Color(0xFFE2E8F0)),
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Row(
                  children: [
                    const Icon(Icons.schedule_rounded,
                        size: 17, color: Color(0xFF059669)),
                    const SizedBox(width: 8),
                    Text(
                      'Started: ${_telemetryService.tripStartedAt != null ? _formatClockTime(_telemetryService.tripStartedAt!) : "Just now"}',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: Color(0xFF0F172A),
                      ),
                    ),
                  ],
                ),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: const Color(0xFFECFDF5),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text(
                    _tripDirection == 'to_home' ? 'To Home' : 'To Campus',
                    style: const TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.bold,
                      color: Color(0xFF065F46),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),

          // Live Destination Banner with inline Edit
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: const Color(0xFFE2E8F0)),
            ),
            child: Row(
              children: [
                const Icon(Icons.location_on_rounded,
                    size: 18, color: Color(0xFF10B981)),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'CURRENT DESTINATION',
                        style: TextStyle(
                          fontSize: 10,
                          fontWeight: FontWeight.bold,
                          color: Color(0xFF64748B),
                          letterSpacing: 0.6,
                        ),
                      ),
                      Text(
                        _currentDestination.isNotEmpty
                            ? _currentDestination
                            : 'Tap Edit to set bus destination',
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                          color: _currentDestination.isNotEmpty
                              ? const Color(0xFF0F172A)
                              : const Color(0xFF94A3B8),
                        ),
                      ),
                    ],
                  ),
                ),
                TextButton.icon(
                  onPressed: _handleEditDestination,
                  icon: const Icon(Icons.edit_rounded, size: 15),
                  label: const Text('Edit'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),

          // Hero QR Card
          Container(
            padding: const EdgeInsets.all(22.0),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: const Color(0xFFE2E8F0)),
              boxShadow: [
                BoxShadow(
                  color: const Color(0xFF0F172A).withValues(alpha: 0.04),
                  blurRadius: 14,
                  offset: const Offset(0, 4),
                ),
              ],
            ),
            child: Column(
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'Passenger Pass QR',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                        color: Color(0xFF0F172A),
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 8, vertical: 3),
                      decoration: BoxDecoration(
                        color: const Color(0xFFECFDF5),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: const Row(
                        children: [
                          Icon(Icons.autorenew_rounded,
                              size: 13, color: Color(0xFF10B981)),
                          SizedBox(width: 4),
                          Text(
                            'Auto-refreshing 15s',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF065F46),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: const Color(0xFFF8FAFC),
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: const Color(0xFFE2E8F0)),
                  ),
                  child: _currentQrPayload.isNotEmpty
                      ? QrImageView(
                          data: _currentQrPayload,
                          version: QrVersions.auto,
                          size: 200.0,
                        )
                      : const SizedBox(
                          width: 200,
                          height: 200,
                          child: Center(
                            child: CircularProgressIndicator(
                              color: Color(0xFF10B981),
                            ),
                          ),
                        ),
                ),
                const SizedBox(height: 14),
                const Text(
                  'Auto-refreshing boarding pass (HMAC-SHA256)',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 11,
                    color: Color(0xFF64748B),
                  ),
                ),
                const SizedBox(height: 18),
                Container(
                  width: double.infinity,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                  decoration: BoxDecoration(
                    color: const Color(0xFF0F172A),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'ON BOARD NOW',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF94A3B8),
                              letterSpacing: 0.8,
                            ),
                          ),
                          SizedBox(height: 2),
                          Text(
                            'Live AppSync Sync • Voice TTS',
                            style: TextStyle(
                              fontSize: 11,
                              color: Color(0xFF10B981),
                            ),
                          ),
                        ],
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 16, vertical: 6),
                        decoration: BoxDecoration(
                          // Red once the bus is over its seat capacity
                          color: _boardedCount > widget.session.busCapacity
                              ? const Color(0xFFDC2626)
                              : const Color(0xFF10B981),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: Text(
                          _boardedCount > widget.session.busCapacity
                              ? '$_boardedCount/${widget.session.busCapacity}'
                              : '$_boardedCount',
                          style: const TextStyle(
                            fontSize: 26,
                            fontWeight: FontWeight.w900,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 18),

          SizedBox(
            width: double.infinity,
            height: 48,
            child: OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                side: const BorderSide(color: Color(0xFF0F172A), width: 1.2),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                ),
              ),
              icon: const Icon(Icons.groups_rounded, color: Color(0xFF0F172A)),
              label: Text(
                'PASSENGERS ($_boardedCount ON BOARD)',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w800,
                  color: Color(0xFF0F172A),
                ),
              ),
              onPressed: () => PassengerRosterSheet.show(context, _telemetryService),
            ),
          ),
          const SizedBox(height: 12),

          // Bottom Action Row
          Row(
            children: [
              Expanded(
                flex: 1,
                child: SizedBox(
                  height: 54,
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      side: const BorderSide(
                          color: Color(0xFFD97706), width: 1.5),
                      backgroundColor: const Color(0xFFFFFBEB),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                    ),
                    icon: const Icon(
                      Icons.warning_amber_rounded,
                      color: Color(0xFFD97706),
                      size: 20,
                    ),
                    label: const Text(
                      'SOS ALERT',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.bold,
                        color: Color(0xFFB45309),
                      ),
                    ),
                    onPressed: _handleTriggerSos,
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: 2,
                child: SizedBox(
                  height: 54,
                  child: ElevatedButton.icon(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFFEF4444),
                      foregroundColor: Colors.white,
                      elevation: 0,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                    ),
                    icon: const Icon(Icons.stop_circle_rounded, size: 22),
                    label: const Text(
                      'END TRIP',
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.8,
                      ),
                    ),
                    onPressed: _handleEndTrip,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
        ],
      ),
    );
  }

  Widget _buildDirectionOption({
    required String label,
    required IconData icon,
    required bool isSelected,
    required VoidCallback onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(9),
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 9),
        decoration: BoxDecoration(
          color: isSelected ? Colors.white : Colors.transparent,
          borderRadius: BorderRadius.circular(9),
          boxShadow: isSelected
              ? [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.05),
                    blurRadius: 4,
                    offset: const Offset(0, 2),
                  ),
                ]
              : null,
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(
              icon,
              size: 16,
              color: isSelected
                  ? const Color(0xFF059669)
                  : const Color(0xFF64748B),
            ),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: isSelected ? FontWeight.bold : FontWeight.w500,
                color: isSelected
                    ? const Color(0xFF0F172A)
                    : const Color(0xFF64748B),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
