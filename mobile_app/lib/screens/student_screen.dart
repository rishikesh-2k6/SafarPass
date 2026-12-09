import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/user_session.dart';
import '../services/emergency_buzzer_service.dart';
import '../services/student_boarding_service.dart';
import '../utils/bus_motion.dart';
import '../utils/route_helpers.dart';
import '../utils/route_progress.dart';
import '../widgets/live_bus_widgets.dart';
import '../widgets/change_pin_dialog.dart';

class StudentScreen extends StatefulWidget {
  final UserSession session;

  const StudentScreen({super.key, required this.session});

  @override
  State<StudentScreen> createState() => _StudentScreenState();
}

class _StudentScreenState extends State<StudentScreen>
    with TickerProviderStateMixin {
  late final StudentBoardingService _boardingService;
  final MapController _mapController = MapController();
  final MobileScannerController _scannerController = MobileScannerController();

  late BusLocationData _busLocation;
  StreamSubscription<BusLocationData>? _busLocationSub;

  bool _isProcessingScan = false;
  bool _isSatellite = false;
  bool _isMapReady = false;
  bool _followBus = true;
  bool _isSendingSos = false;
  String? _activeBuzzerBanner;
  String? _dismissedBuzzerId;
  BoardingResult? _boardingResult;
  // The passenger's current ride from the server, so it survives app restarts
  RideInfo? _currentRide;
  Timer? _rideStatusTimer;
  // Shows the scanner while on board, to scan off
  bool _scanToGetOff = false;

  String get _studentId => widget.session.loginId;
  String get _studentName => widget.session.fullName;
  String get _assignedBusId => widget.session.assignedBusId;
  bool get _feePaid => widget.session.feePaid;

  @override
  void initState() {
    super.initState();
    _boardingService = StudentBoardingService(session: widget.session);
    _busLocation = _boardingService.currentBusLocation;
    _motion = BusMotion(
      vsync: this,
      initial: LatLng(_busLocation.lat, _busLocation.lng),
      heading: _busLocation.heading,
    );
    _motion.pose.addListener(_followPose);
    _refreshRideStatus();
    // Picks up drop-offs recorded by the driver or at trip end
    _rideStatusTimer = Timer.periodic(
      const Duration(seconds: 20),
      (_) => _refreshRideStatus(),
    );
    _busLocationSub = _boardingService.busLocationStream.listen((loc) {
      if (loc.buzzerAlertId != null &&
          loc.buzzerAlertId!.isNotEmpty &&
          loc.buzzerAlertId != _dismissedBuzzerId &&
          (loc.buzzerTarget == 'passengers' || loc.buzzerTarget == 'all')) {
        EmergencyBuzzerService.instance.triggerForAlert(loc.buzzerAlertId);
        if (mounted) {
          setState(() {
            _activeBuzzerBanner =
                loc.buzzerMessage ?? 'EMERGENCY ALERT ON BUS ${loc.busId}';
          });
        }
      }
      if (mounted) {
        _onBusFix(loc);
      }
    });
  }

  bool get _canTriggerPassengerSos => _currentRide?.isOnBoard == true;

  // Smooth movement and arrival estimates
  late final BusMotion _motion;
  double _speedKmh = 0;
  String? _nearbyAlertTripId;

  void _followPose() {
    if (_isMapReady && _followBus) {
      _mapController.move(_motion.pose.value.position, _mapController.camera.zoom);
    }
  }

  void _onBusFix(BusLocationData loc) {
    setState(() => _busLocation = loc);
    _motion.moveTo(LatLng(loc.lat, loc.lng), loc.heading);
    // Smoothed recent speed, so one red light does not swing the arrival time
    _speedKmh = loc.speed > 2 ? (_speedKmh == 0 ? loc.speed : _speedKmh * 0.7 + loc.speed * 0.3) : _speedKmh * 0.9;
  }

  bool get _tripLive =>
      _busLocation.tripId.isNotEmpty &&
      (_busLocation.tripStatus == 'active' || _busLocation.tripStatus == 'sos');

  /// One in-app alert per trip when the bus is close to the passenger's stop.
  void _maybeAlertBusNearby(RouteProgress p, BusStopPoint? target) {
    if (target == null || _currentRide != null || p.targetPassed) return;
    if (_nearbyAlertTripId == _busLocation.tripId) return;
    final bool near = (p.etaMinutes != null && p.etaMinutes! <= 5) ||
        (p.stopsAway != null && p.stopsAway! <= 2);
    if (!near) return;
    _nearbyAlertTripId = _busLocation.tripId;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          backgroundColor: const Color(0xFF065F46),
          duration: const Duration(seconds: 6),
          content: Text(
            p.etaMinutes != null
                ? 'Your bus is about ${p.etaMinutes} min from ${target.name}.'
                : 'Your bus is ${p.stopsAway} stops from ${target.name}.',
          ),
        ),
      );
    });
  }

  Future<void> _refreshRideStatus() async {
    final status = await _boardingService.fetchRideStatus();
    if (!mounted || status == null) return;
    final RideInfo? current =
        status.current?.isOnBoard == true ? status.current : null;
    setState(() => _currentRide = current);
    // Follow the bus the passenger is actually on, or go back to their own bus
    await _boardingService.trackBus(current?.busId ?? _assignedBusId);
  }

  Future<bool> _confirmGetOff(String? stopName) async {
    final bool? confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Get off here?'),
        content: Text(
          stopName != null
              ? 'Your drop-off will be recorded near $stopName.'
              : 'Your drop-off will be recorded at your current location.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Stay on bus'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Get off'),
          ),
        ],
      ),
    );
    return confirmed == true;
  }

  Future<void> _handlePassengerSos() async {
    if (!_canTriggerPassengerSos || _isSendingSos) return;
    final String? category = await showSosCategoryPickerDialog(
      context,
      title: 'Passenger Emergency SOS',
      subtitle:
          'Select the emergency type. If more than 50% of boarded passengers press SOS, the Driver buzzer and Admin Dispatch alert trigger automatically.',
    );
    if (category == null || !mounted) return;

    setState(() => _isSendingSos = true);
    final res = await _boardingService.sendPassengerSos(category: category);
    if (!mounted) return;
    setState(() => _isSendingSos = false);

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        backgroundColor: res.success
            ? (res.escalated ? const Color(0xFFDC2626) : const Color(0xFFD97706))
            : const Color(0xFFEF4444),
        duration: const Duration(seconds: 4),
        content: Text(res.message),
      ),
    );
  }

  Future<void> _locateBus() async {
    setState(() {
      _followBus = true;
    });
    final latest = await _boardingService.refreshLocation();
    if (!mounted) return;
    final target = latest ?? _busLocation;
    if (_isMapReady) {
      _motion.moveTo(LatLng(target.lat, target.lng), target.heading);
      _mapController.move(_motion.pose.value.position, 16.0);
    }
  }

  Future<void> _openInGoogleMaps() async {
    final Uri uri = Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=${_busLocation.lat},${_busLocation.lng}&travelmode=walking',
    );
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not open Google Maps: $e')),
        );
      }
    }
  }

  Future<void> _handleBarcodeDetected(BarcodeCapture capture) async {
    if (_isProcessingScan) return;

    final List<Barcode> barcodes = capture.barcodes;
    for (final barcode in barcodes) {
      final String? rawVal = barcode.rawValue;
      if (rawVal != null && rawVal.isNotEmpty && rawVal.contains('|')) {
        setState(() {
          _isProcessingScan = true;
        });

        BoardingResult result = await _boardingService.verifyAndBoard(rawVal);
        if (!mounted) return;

        // Already on this bus: the same QR gets them off, after confirming
        if (result.needsConfirmation) {
          await _scannerController.stop();
          if (!mounted) return;
          final bool confirmed = await _confirmGetOff(result.stopName);
          if (!mounted) return;
          if (!confirmed) {
            setState(() {
              _isProcessingScan = false;
              _scanToGetOff = false;
            });
            return;
          }
          result = await _boardingService.verifyAndBoard(
            rawVal,
            confirmAlight: true,
          );
          if (!mounted) return;
        }

        if (result.isSuccess) {
          await _scannerController.stop();
        }
        setState(() {
          _boardingResult = result;
          _isProcessingScan = false;
          if (result.isSuccess) _scanToGetOff = false;
        });
        if (result.isSuccess) await _refreshRideStatus();
        break;
      }
    }
  }

  Future<void> _resetScanner() async {
    setState(() {
      _boardingResult = null;
      _isProcessingScan = false;
      _scanToGetOff = false;
    });
    try {
      await _scannerController.start();
    } catch (_) {}
  }

  @override
  void dispose() {
    _rideStatusTimer?.cancel();
    _busLocationSub?.cancel();
    EmergencyBuzzerService.instance.stopBuzzer();
    _boardingService.dispose();
    _scannerController.dispose();
    _motion.pose.removeListener(_followPose);
    _motion.dispose();
    _mapController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final String activeDest = _busLocation.destination.isNotEmpty
        ? _busLocation.destination
        : (widget.session.destination ?? '');
    final List<BusStopPoint> routeStops = parseBusStops(
      _busLocation.stopsJson ?? widget.session.stopsJson,
    );
    final List<LatLng> routePolyline = parseBusPolyline(
      _busLocation.routePolylineJson ?? widget.session.routePolylineJson,
      routeStops,
    );
    final bool onBoard = _currentRide?.isOnBoard == true;
    final BusStopPoint? targetStop = viewerTargetStop(
      pickup: parseStopPoint(widget.session.pickupStopJson),
      drop: parseStopPoint(widget.session.dropStopJson),
      tripDirection: _busLocation.tripDirection,
      onBoard: onBoard,
    );
    final RouteProgress? progress = _tripLive
        ? computeRouteProgress(
            route: routePolyline,
            stops: routeStops,
            bus: LatLng(_busLocation.lat, _busLocation.lng),
            target: targetStop,
            speedKmh: _speedKmh,
          )
        : null;
    if (progress != null) _maybeAlertBusNearby(progress, targetStop);

    return Scaffold(
      backgroundColor: const Color(0xFFF8FAFC),
      appBar: AppBar(
        elevation: 0,
        backgroundColor: Colors.white,
        foregroundColor: const Color(0xFF0F172A),
        title: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _studentName,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 16,
                      color: Color(0xFF0F172A),
                    ),
                  ),
                  Text(
                    activeDest.isNotEmpty
                        ? 'Bus $_assignedBusId → $activeDest'
                        : 'Transit Pass • Bus $_assignedBusId',
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11,
                      color: Colors.grey.shade600,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: const Color(0xFFF1F5F9),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFFE2E8F0)),
              ),
              child: Text(
                _studentId,
                style: const TextStyle(
                  fontSize: 12,
                  fontFamily: 'monospace',
                  fontWeight: FontWeight.bold,
                  color: Color(0xFF0F172A),
                ),
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Change PIN',
            icon: const Icon(
              Icons.lock_reset_rounded,
              color: Color(0xFF64748B),
              size: 21,
            ),
            onPressed: () => showChangePinDialog(
              context,
              sessionToken: widget.session.sessionToken,
            ),
          ),
          IconButton(
            tooltip: 'Logout',
            icon: const Icon(
              Icons.logout_rounded,
              color: Color(0xFF64748B),
              size: 20,
            ),
            onPressed: () => Navigator.pop(context),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (_activeBuzzerBanner != null)
              Container(
                width: double.infinity,
                padding:
                    const EdgeInsets.symmetric(vertical: 8, horizontal: 14),
                color: const Color(0xFFDC2626),
                child: Row(
                  children: [
                    const Icon(Icons.notifications_active_rounded,
                        color: Colors.white, size: 20),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _activeBuzzerBanner!,
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w800,
                          color: Colors.white,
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
                        setState(() {
                          _dismissedBuzzerId = _busLocation.buzzerAlertId;
                          _activeBuzzerBanner = null;
                        });
                      },
                      child: const Text(
                        'Silence',
                        style: TextStyle(
                            fontSize: 11, fontWeight: FontWeight.bold),
                      ),
                    ),
                  ],
                ),
              ),
            if (!_feePaid)
              Container(
                width: double.infinity,
                padding:
                    const EdgeInsets.symmetric(vertical: 6, horizontal: 16),
                decoration: BoxDecoration(
                  color: widget.session.busOverrideActive
                      ? const Color(0xFFECFDF5)
                      : const Color(0xFFFEF3C7),
                  border: Border(
                    bottom: BorderSide(
                      color: widget.session.busOverrideActive
                          ? const Color(0xFFA7F3D0)
                          : const Color(0xFFFDE68A),
                    ),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(
                      widget.session.busOverrideActive
                          ? Icons.verified_rounded
                          : Icons.warning_amber_rounded,
                      size: 16,
                      color: widget.session.busOverrideActive
                          ? const Color(0xFF059669)
                          : const Color(0xFFB45309),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        widget.session.busOverrideActive
                            ? 'Fee pending — Admin temporary grace boarding approved for $_assignedBusId.'
                            : 'Transport fee pending/expired. Clear dues with accounts (map tracking stays open).',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: widget.session.busOverrideActive
                              ? const Color(0xFF065F46)
                              : const Color(0xFF92400E),
                        ),
                      ),
                    ),
                  ],
                ),
              ),

            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16.0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Live Bus Map Card
                    Container(
                      height: 270,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(color: const Color(0xFFE2E8F0)),
                        boxShadow: [
                          BoxShadow(
                            color:
                                const Color(0xFF0F172A).withValues(alpha: 0.04),
                            blurRadius: 10,
                            offset: const Offset(0, 3),
                          ),
                        ],
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(16),
                        child: Stack(
                          children: [
                            FlutterMap(
                              mapController: _mapController,
                              options: MapOptions(
                                initialCenter: _motion.pose.value.position,
                                initialZoom: 15.0,
                                onMapReady: () {
                                  _isMapReady = true;
                                  _mapController.move(
                                    _motion.pose.value.position,
                                    15.5,
                                  );
                                },
                                onPositionChanged: (_, bool hasGesture) {
                                  if (hasGesture && _followBus) {
                                    setState(() {
                                      _followBus = false;
                                    });
                                  }
                                },
                              ),
                              children: [
                                TileLayer(
                                  urlTemplate: _isSatellite
                                      ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
                                      : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                                  userAgentPackageName: 'com.vahansync.app',
                                ),
                                if (routePolyline.length >= 2)
                                  PolylineLayer(
                                    polylines: [
                                      Polyline(
                                        points: routePolyline,
                                        strokeWidth: 4.0,
                                        color: const Color(0xFF10B981)
                                            .withValues(alpha: progress != null ? 0.35 : 0.8),
                                      ),
                                      // Road still to cover to this passenger's stop
                                      if (progress != null && progress.ahead.length >= 2)
                                        Polyline(
                                          points: progress.ahead,
                                          strokeWidth: 6.0,
                                          color: const Color(0xFF059669),
                                        ),
                                    ],
                                  ),
                                MarkerLayer(
                                  markers: [
                                    for (int i = 0; i < routeStops.length; i++)
                                      Marker(
                                        point: LatLng(
                                          routeStops[i].lat,
                                          routeStops[i].lng,
                                        ),
                                        width: 24,
                                        height: 24,
                                        child: Tooltip(
                                          message:
                                              '#${i + 1}: ${routeStops[i].name}',
                                          child: Container(
                                            decoration: BoxDecoration(
                                              color: const Color(0xFF2563EB),
                                              shape: BoxShape.circle,
                                              border: Border.all(
                                                color: Colors.white,
                                                width: 2,
                                              ),
                                            ),
                                            child: Center(
                                              child: Text(
                                                '${i + 1}',
                                                style: const TextStyle(
                                                  color: Colors.white,
                                                  fontSize: 10,
                                                  fontWeight: FontWeight.bold,
                                                ),
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                                // Only this layer rebuilds while the bus glides
                                ValueListenableBuilder<BusPose>(
                                  valueListenable: _motion.pose,
                                  builder: (_, pose, _) => MarkerLayer(
                                    markers: [
                                      Marker(
                                        point: pose.position,
                                        width: 56,
                                        height: 56,
                                        child: BusHeadingMarker(heading: pose.heading),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),

                            // Speed & status pill (top-left)
                            Positioned(
                              top: 10,
                              left: 10,
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                    horizontal: 10, vertical: 5),
                                decoration: BoxDecoration(
                                  color: Colors.white.withValues(alpha: 0.95),
                                  borderRadius: BorderRadius.circular(20),
                                  boxShadow: [
                                    BoxShadow(
                                      color:
                                          Colors.black.withValues(alpha: 0.08),
                                      blurRadius: 6,
                                      offset: const Offset(0, 2),
                                    ),
                                  ],
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Container(
                                      width: 8,
                                      height: 8,
                                      decoration: BoxDecoration(
                                        color: _busLocation.hasServerFix
                                            ? const Color(0xFF10B981)
                                            : Colors.amber.shade600,
                                        shape: BoxShape.circle,
                                      ),
                                    ),
                                    const SizedBox(width: 6),
                                    Text(
                                      '$_assignedBusId • ${_busLocation.speed.toStringAsFixed(0)} km/h',
                                      style: const TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.bold,
                                        color: Color(0xFF0F172A),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),

                            // Destination badge (bottom-left)
                            if (activeDest.isNotEmpty)
                              Positioned(
                                bottom: 10,
                                left: 10,
                                right: 140,
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                      horizontal: 10, vertical: 6),
                                  decoration: BoxDecoration(
                                    color: Colors.white.withValues(alpha: 0.95),
                                    borderRadius: BorderRadius.circular(14),
                                    border: Border.all(
                                        color: const Color(0xFFE2E8F0)),
                                    boxShadow: [
                                      BoxShadow(
                                        color: Colors.black
                                            .withValues(alpha: 0.08),
                                        blurRadius: 6,
                                        offset: const Offset(0, 2),
                                      ),
                                    ],
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      const Icon(Icons.location_on_rounded,
                                          size: 14, color: Color(0xFF10B981)),
                                      const SizedBox(width: 4),
                                      Flexible(
                                        child: Text(
                                          'To: $activeDest',
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.bold,
                                            color: Color(0xFF0F172A),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),

                            // Street / Satellite chip (top-right)
                            Positioned(
                              top: 10,
                              right: 10,
                              child: InkWell(
                                onTap: () {
                                  setState(() {
                                    _isSatellite = !_isSatellite;
                                  });
                                },
                                borderRadius: BorderRadius.circular(16),
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                      horizontal: 10, vertical: 5),
                                  decoration: BoxDecoration(
                                    color: Colors.white.withValues(alpha: 0.95),
                                    borderRadius: BorderRadius.circular(16),
                                    border: Border.all(
                                        color: const Color(0xFFE2E8F0)),
                                    boxShadow: [
                                      BoxShadow(
                                        color: Colors.black
                                            .withValues(alpha: 0.06),
                                        blurRadius: 6,
                                        offset: const Offset(0, 2),
                                      ),
                                    ],
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(
                                        _isSatellite
                                            ? Icons.map_rounded
                                            : Icons.satellite_alt_rounded,
                                        size: 14,
                                        color: const Color(0xFF0F172A),
                                      ),
                                      const SizedBox(width: 4),
                                      Text(
                                        _isSatellite ? 'Street' : 'Satellite',
                                        style: const TextStyle(
                                          fontSize: 11,
                                          fontWeight: FontWeight.bold,
                                          color: Color(0xFF0F172A),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),

                            // Locate / Recenter on Bus Floating Button (side of map)
                            Positioned(
                              bottom: 52,
                              right: 10,
                              child: FloatingActionButton.small(
                                heroTag: 'student_locate_bus',
                                tooltip: 'Locate Bus',
                                backgroundColor: _followBus
                                    ? const Color(0xFF10B981)
                                    : Colors.white,
                                foregroundColor: _followBus
                                    ? Colors.white
                                    : const Color(0xFF0F172A),
                                elevation: 4,
                                onPressed: _locateBus,
                                child: const Icon(
                                    Icons.my_location_rounded,
                                    size: 18),
                              ),
                            ),

                            // Google Maps button (bottom-right)
                            Positioned(
                              bottom: 10,
                              right: 10,
                              child: InkWell(
                                onTap: _openInGoogleMaps,
                                borderRadius: BorderRadius.circular(20),
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                      horizontal: 12, vertical: 7),
                                  decoration: BoxDecoration(
                                    color: const Color(0xFF0F172A),
                                    borderRadius: BorderRadius.circular(20),
                                    boxShadow: [
                                      BoxShadow(
                                        color: Colors.black
                                            .withValues(alpha: 0.2),
                                        blurRadius: 6,
                                        offset: const Offset(0, 2),
                                      ),
                                    ],
                                  ),
                                  child: const Text(
                                    'Google Maps ↗',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.bold,
                                      color: Colors.white,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    if (progress != null) ...[
                      const SizedBox(height: 12),
                      ArrivalCard(
                        progress: progress,
                        stops: routeStops,
                        target: targetStop,
                        targetLabel: targetStop?.name ?? 'your stop',
                        onBoard: onBoard,
                      ),
                    ],
                    const SizedBox(height: 16),

                    // Bottom Boarding Card
                    Container(
                      padding: const EdgeInsets.all(18.0),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(20),
                        border: Border.all(color: const Color(0xFFE2E8F0)),
                        boxShadow: [
                          BoxShadow(
                            color:
                                const Color(0xFF0F172A).withValues(alpha: 0.04),
                            blurRadius: 14,
                            offset: const Offset(0, 4),
                          ),
                        ],
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 12, vertical: 10),
                            decoration: BoxDecoration(
                              color: const Color(0xFFECFDF5),
                              borderRadius: BorderRadius.circular(12),
                              border:
                                  Border.all(color: const Color(0xFFA7F3D0)),
                            ),
                            child: const Row(
                              children: [
                                Icon(Icons.qr_code_scanner_rounded,
                                    size: 18, color: Color(0xFF059669)),
                                SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    'Scan Bus QR on boarding to verify attendance & unlock your Trip Pass and SOS.',
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: Color(0xFF065F46),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 14),
                          _buildScanQrTab(),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),

                    // Passenger Emergency SOS Card (gated: Active trip + Boarded)
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: _canTriggerPassengerSos
                              ? const Color(0xFFFCA5A5)
                              : const Color(0xFFE2E8F0),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          SizedBox(
                            height: 46,
                            child: OutlinedButton.icon(
                              style: OutlinedButton.styleFrom(
                                side: BorderSide(
                                  color: _canTriggerPassengerSos
                                      ? const Color(0xFFDC2626)
                                      : const Color(0xFFCBD5E1),
                                  width: 1.5,
                                ),
                                backgroundColor: _canTriggerPassengerSos
                                    ? const Color(0xFFFEF2F2)
                                    : const Color(0xFFF8FAFC),
                                foregroundColor: _canTriggerPassengerSos
                                    ? const Color(0xFFB91C1C)
                                    : const Color(0xFF94A3B8),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(12),
                                ),
                              ),
                              icon: const Icon(Icons.warning_amber_rounded,
                                  size: 20),
                              label: Text(
                                _isSendingSos
                                    ? 'Sending SOS...'
                                    : 'PASSENGER SOS ALERT',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  fontSize: 13,
                                ),
                              ),
                              onPressed: _canTriggerPassengerSos &&
                                      !_isSendingSos
                                  ? _handlePassengerSos
                                  : null,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            _canTriggerPassengerSos
                                ? 'On board ${_currentRide?.busId ?? ''} (${_busLocation.sosReporterCount}/${_busLocation.onBoardCount} SOS votes). >50% alerts Driver buzzer & Admin.'
                                : 'Enabled after scanning Bus QR on an active trip (>50% passenger votes alert Driver & Admin).',
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              fontSize: 11,
                              color: Color(0xFF64748B),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildScanQrTab() {
    if (_boardingResult != null && _boardingResult!.isSuccess) {
      return _buildVerifiedPassCard(_boardingResult!);
    }
    if (_currentRide != null && !_scanToGetOff) {
      return _buildOnBoardCard(_currentRide!);
    }

    return Column(
      children: [
        if (_scanToGetOff)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              children: [
                const Expanded(
                  child: Text(
                    'Scan the bus QR as you get off',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF0F172A),
                    ),
                  ),
                ),
                TextButton(
                  onPressed: () => setState(() => _scanToGetOff = false),
                  child: const Text('Cancel'),
                ),
              ],
            ),
          ),
        Container(
          height: 240,
          width: double.infinity,
          decoration: BoxDecoration(
            color: Colors.black,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: const Color(0xFFE2E8F0)),
          ),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: Stack(
              fit: StackFit.expand,
              children: [
                MobileScanner(
                  controller: _scannerController,
                  onDetect: _handleBarcodeDetected,
                ),
                Center(
                  child: Container(
                    width: 160,
                    height: 160,
                    decoration: BoxDecoration(
                      border: Border.all(
                        color: const Color(0xFF10B981),
                        width: 2.5,
                      ),
                      borderRadius: BorderRadius.circular(16),
                    ),
                  ),
                ),
                if (_isProcessingScan)
                  Container(
                    color: Colors.black54,
                    child: const Center(
                      child:
                          CircularProgressIndicator(color: Color(0xFF10B981)),
                    ),
                  ),
                Positioned(
                  bottom: 8,
                  left: 0,
                  right: 0,
                  child: Center(
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 10, vertical: 3),
                      decoration: BoxDecoration(
                        color: Colors.black54,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: const Text(
                        'Align rotating bus QR within frame',
                        style: TextStyle(color: Colors.white, fontSize: 11),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
        if (_boardingResult != null && !_boardingResult!.isSuccess)
          Container(
            margin: const EdgeInsets.only(top: 10),
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: const Color(0xFFFEF2F2),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFFFECACA)),
            ),
            child: Row(
              children: [
                const Icon(Icons.error_outline_rounded,
                    color: Color(0xFFDC2626), size: 18),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    _boardingResult!.message,
                    style: const TextStyle(
                      fontSize: 11,
                      color: Color(0xFF991B1B),
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close,
                      size: 14, color: Color(0xFFDC2626)),
                  onPressed: _resetScanner,
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                ),
              ],
            ),
          ),
      ],
    );
  }

  String _clock(DateTime? dt) {
    if (dt == null) return 'Now';
    final DateTime l = dt.toLocal();
    final int h = l.hour % 12 == 0 ? 12 : l.hour % 12;
    return '$h:${l.minute.toString().padLeft(2, '0')} ${l.hour >= 12 ? 'PM' : 'AM'}';
  }

  Widget _buildOnBoardCard(RideInfo ride) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: const Color(0xFFECFDF5),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFA7F3D0)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(Icons.directions_bus_rounded, color: Color(0xFF059669)),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'ON BOARD ${ride.busId}${ride.isGuest ? ' (guest)' : ''}',
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w900,
                    color: Color(0xFF065F46),
                  ),
                ),
              ),
            ],
          ),
          const Divider(height: 20),
          _buildPassRow('Got on', _clock(ride.boardedAt)),
          const SizedBox(height: 6),
          _buildPassRow('Boarding stop', ride.boardStopName ?? 'Off-route location'),
          const SizedBox(height: 14),
          SizedBox(
            height: 44,
            child: ElevatedButton.icon(
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF0F172A),
                foregroundColor: Colors.white,
              ),
              icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
              label: const Text(
                'Scan QR to get off',
                style: TextStyle(fontWeight: FontWeight.bold),
              ),
              onPressed: () async {
                setState(() {
                  _scanToGetOff = true;
                  _boardingResult = null;
                });
                try {
                  await _scannerController.start();
                } catch (_) {}
              },
            ),
          ),
          const SizedBox(height: 6),
          const Text(
            'Getting off before your stop? Scan the bus QR at the door.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 11, color: Color(0xFF047857)),
          ),
        ],
      ),
    );
  }

  Widget _buildVerifiedPassCard(BoardingResult result) {
    final bool gotOff = result.action == 'alighted';
    final Color accent = gotOff ? const Color(0xFF2563EB) : const Color(0xFF10B981);
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: gotOff ? const Color(0xFFEFF6FF) : const Color(0xFFECFDF5),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: gotOff ? const Color(0xFFBFDBFE) : const Color(0xFFA7F3D0),
        ),
      ),
      child: Column(
        children: [
          Container(
            width: 48,
            height: 48,
            decoration: BoxDecoration(color: accent, shape: BoxShape.circle),
            child: Icon(
              gotOff ? Icons.logout_rounded : Icons.check_rounded,
              color: Colors.white,
              size: 28,
            ),
          ),
          const SizedBox(height: 10),
          Text(
            gotOff ? 'DROP-OFF RECORDED' : 'BOARDING VERIFIED',
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w900,
              color: gotOff ? const Color(0xFF1E40AF) : const Color(0xFF065F46),
              letterSpacing: 0.8,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            result.message,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 11,
              color: gotOff ? const Color(0xFF1D4ED8) : const Color(0xFF047857),
            ),
          ),
          if (result.overCapacity) ...[
            const SizedBox(height: 6),
            const Text(
              'This bus is over its seat capacity.',
              style: TextStyle(fontSize: 11, color: Color(0xFFB45309)),
            ),
          ],
          const Divider(height: 20),
          _buildPassRow('Passenger', '$_studentName ($_studentId)'),
          const SizedBox(height: 6),
          _buildPassRow(
            'Bus',
            '${result.busId ?? _assignedBusId}${result.isGuest ? ' (guest)' : ''}',
          ),
          const SizedBox(height: 6),
          _buildPassRow(gotOff ? 'Drop-off stop' : 'Boarding stop',
              result.stopName ?? 'Off-route location'),
          const SizedBox(height: 6),
          _buildPassRow(
            gotOff ? 'Got off at' : 'Got on at',
            _clock(gotOff ? result.alightedAt : result.boardedAt),
          ),
          const SizedBox(height: 14),
          SizedBox(
            width: double.infinity,
            height: 42,
            child: OutlinedButton(
              style: OutlinedButton.styleFrom(
                side: BorderSide(color: accent),
                foregroundColor:
                    gotOff ? const Color(0xFF1E40AF) : const Color(0xFF065F46),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              onPressed: _resetScanner,
              child: const Text(
                'Done',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildPassRow(String label, String value) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(
          label,
          style: const TextStyle(fontSize: 11, color: Color(0xFF64748B)),
        ),
        Flexible(
          child: Text(
            value,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.bold,
              color: Color(0xFF0F172A),
            ),
          ),
        ),
      ],
    );
  }
}
