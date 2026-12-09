// ignore_for_file: unnecessary_import
import 'dart:async';
import 'dart:convert';
import 'package:amplify_api/amplify_api.dart';
import 'package:amplify_flutter/amplify_flutter.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import '../models/user_session.dart';
import 'auth_session_service.dart';

/// One passenger in the driver's list for the current trip.
class RosterPassenger {
  final String loginId;
  final String fullName;
  final String? pickupStop;
  final String? dropStop;

  /// waiting | on_board | got_off
  final String status;
  final bool isGuest;
  final String? boardStopName;
  final String? alightStopName;

  const RosterPassenger({
    required this.loginId,
    required this.fullName,
    required this.status,
    this.pickupStop,
    this.dropStop,
    this.isGuest = false,
    this.boardStopName,
    this.alightStopName,
  });

  factory RosterPassenger.fromJson(Map<String, dynamic> m) => RosterPassenger(
        loginId: m['loginId'] as String? ?? '',
        fullName: m['fullName'] as String? ?? 'Passenger',
        status: m['status'] as String? ?? 'waiting',
        pickupStop: m['pickupStop'] as String?,
        dropStop: m['dropStop'] as String?,
        isGuest: m['isGuest'] == true,
        boardStopName: m['boardStopName'] as String?,
        alightStopName: m['alightStopName'] as String?,
      );
}

class DriverTelemetryService {
  final UserSession session;

  String get busId => session.assignedBusId;
  String get driverId => session.loginId;
  String get _qrSecret => session.qrSecret ?? '';

  DriverTelemetryService({required this.session}) {
    currentDestination = session.destination ?? '';
  }

  String? activeTripId;
  bool isTripActive = false;
  String currentQrPayload = '';
  String currentDestination = '';
  String tripDirection =
      DateTime.now().hour < 12 ? 'to_campus' : 'to_home';
  DateTime? tripStartedAt;
  DateTime? lastTripStartedAt;
  DateTime? lastTripEndedAt;
  String? lastTripDirection;
  String currentTripStatus = 'idle';
  String? _lastEmittedBuzzerId;
  int boardedCount = 0;

  double currentLat = 16.4632;
  double currentLng = 80.5064;
  double currentSpeed = 0.0;
  double currentHeading = 0.0;

  final ValueNotifier<String> gpsStatus =
      ValueNotifier<String>('Acquiring GPS signal...');

  Timer? _gpsWatchdogTimer;
  Timer? _qrTimer;
  StreamSubscription<Position>? _positionSubscription;
  StreamSubscription<GraphQLResponse<String>>? _subscription;
  DateTime? _lastGpsMutationTime;
  bool _isDisposed = false;

  final StreamController<String> _qrStreamController =
      StreamController<String>.broadcast();
  final StreamController<int> _boardedCountStreamController =
      StreamController<int>.broadcast();
  final StreamController<bool> _tripStateStreamController =
      StreamController<bool>.broadcast();
  final StreamController<String> _destinationStreamController =
      StreamController<String>.broadcast();
  final StreamController<({String alertId, String target, String message})>
      _buzzerStreamController = StreamController<
          ({String alertId, String target, String message})>.broadcast();
  final StreamController<String> _tripStatusStreamController =
      StreamController<String>.broadcast();

  Stream<String> get qrStream => _qrStreamController.stream;
  Stream<int> get boardedCountStream => _boardedCountStreamController.stream;
  Stream<bool> get tripStateStream => _tripStateStreamController.stream;
  Stream<String> get destinationStream => _destinationStreamController.stream;
  Stream<({String alertId, String target, String message})> get buzzerStream =>
      _buzzerStreamController.stream;
  Stream<String> get tripStatusStream => _tripStatusStreamController.stream;

  void Function(int count)? onBoardedCountChanged;
  void Function(String qrPayload)? onQrPayloadChanged;
  void Function(bool isActive)? onTripStateChanged;

  /// Explicit Runtime Permission Helper for Geolocator
  static Future<void> ensureLocationPermission() async {
    final bool serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      throw 'Turn on Phone GPS / Location Services to enable live bus tracking.';
    }

    LocationPermission permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
      if (permission == LocationPermission.denied) {
        throw 'Location permission was denied. Please allow location access to continue.';
      }
    }

    if (permission == LocationPermission.deniedForever) {
      throw 'Location permission is permanently denied. Please enable it in device app settings.';
    }
  }

  Future<void> _captureInitialRealGps() async {
    try {
      final Position pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 5),
        ),
      );
      currentLat = pos.latitude;
      currentLng = pos.longitude;
      currentSpeed = (pos.speed * 3.6).clamp(0.0, 120.0);
      currentHeading = pos.heading;
      if (!_isDisposed) {
        gpsStatus.value = 'Live GPS (±${pos.accuracy.toStringAsFixed(0)}m)';
      }
    } catch (_) {
      try {
        final Position? last = await Geolocator.getLastKnownPosition();
        if (last != null) {
          currentLat = last.latitude;
          currentLng = last.longitude;
        }
      } catch (_) {}
    }
  }

  Future<Map<String, dynamic>?> _invokeDriverTripAction({
    required String action,
    String? tripId,
    double? lat,
    double? lng,
    double? speed,
    double? heading,
    String? destination,
    String? tripDirection,
    String? sosCategory,
    String? studentLoginId,
    String? endReason,
  }) async {
    const String mutation = r'''
      mutation DriverTripAction(
        $sessionToken: String!
        $action: String!
        $tripId: String
        $lat: Float
        $lng: Float
        $speed: Float
        $heading: Float
        $destination: String
        $tripDirection: String
        $sosCategory: String
        $studentLoginId: String
        $endReason: String
      ) {
        driverTripAction(
          sessionToken: $sessionToken
          action: $action
          tripId: $tripId
          lat: $lat
          lng: $lng
          speed: $speed
          heading: $heading
          destination: $destination
          tripDirection: $tripDirection
          sosCategory: $sosCategory
          studentLoginId: $studentLoginId
          endReason: $endReason
        )
      }
    ''';

    final request = GraphQLRequest<String>(
      document: mutation,
      variables: {
        'sessionToken': session.sessionToken,
        'action': action,
        'tripId': ?tripId,
        'lat': ?lat,
        'lng': ?lng,
        'speed': ?speed,
        'heading': ?heading,
        'destination': ?destination,
        'tripDirection': ?tripDirection,
        'sosCategory': ?sosCategory,
        'studentLoginId': ?studentLoginId,
        'endReason': ?endReason,
      },
      authorizationMode: APIAuthorizationType.apiKey,
    );

    final response = await Amplify.API.mutate(request: request).response;
    if (response.errors.isNotEmpty) {
      throw response.errors.first.message;
    }
    if (response.data == null) return null;

    final Map<String, dynamic>? outer =
        jsonDecode(response.data!) as Map<String, dynamic>?;
    return decodeAwsJsonPayload(outer?['driverTripAction']);
  }

  Future<void> startTrip({String? destination, String? tripDirection}) async {
    if (_qrSecret.isEmpty) {
      throw 'Missing Bus QR signing secret for $busId. Contact fleet admin.';
    }

    await ensureLocationPermission();
    await _captureInitialRealGps();

    final String cleanDest = (destination ?? currentDestination).trim();
    final String resolvedDirection =
        (tripDirection == 'to_home' || tripDirection == 'to_campus')
            ? tripDirection!
            : this.tripDirection;

    final Map<String, dynamic>? result = await _invokeDriverTripAction(
      action: 'start',
      lat: currentLat,
      lng: currentLng,
      destination: cleanDest.isNotEmpty ? cleanDest : null,
      tripDirection: resolvedDirection,
    );

    if (result == null || result['success'] != true) {
      throw result?['message'] as String? ?? 'Failed to initialize trip on server.';
    }

    activeTripId = result['tripId'] as String?;
    if (activeTripId == null || activeTripId!.isEmpty) {
      throw 'Server did not return an active tripId.';
    }

    this.tripDirection =
        (result['tripDirection'] as String?) ?? resolvedDirection;
    final String? serverStartedStr = result['startedAt'] as String?;
    tripStartedAt = serverStartedStr != null
        ? (DateTime.tryParse(serverStartedStr)?.toLocal() ?? DateTime.now())
        : DateTime.now();

    final String? serverDest = result['destination'] as String?;
    if (serverDest != null && serverDest.isNotEmpty) {
      currentDestination = serverDest;
    } else if (cleanDest.isNotEmpty) {
      currentDestination = cleanDest;
    }

    isTripActive = true;
    boardedCount = ((result['onBoardCount'] ?? result['boardedCount']) as num?)?.toInt() ?? 0;
    if (!_isDisposed) {
      _boardedCountStreamController.add(boardedCount);
      _tripStateStreamController.add(true);
      _destinationStreamController.add(currentDestination);
    }
    onTripStateChanged?.call(true);

    _generateRotatingQr();
    _qrTimer?.cancel();
    _qrTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      _generateRotatingQr();
    });

    _startGpsStream();
    _subscribeToBusLocationUpdates();
  }

  Future<void> updateDestination(String destination) async {
    final String clean = destination.trim();
    if (clean.isEmpty) throw 'Destination cannot be empty.';
    if (!isTripActive || activeTripId == null) {
      currentDestination = clean;
      if (!_isDisposed) _destinationStreamController.add(clean);
      return;
    }

    final Map<String, dynamic>? res = await _invokeDriverTripAction(
      action: 'destination',
      tripId: activeTripId,
      destination: clean,
    );
    if (res == null || res['success'] != true) {
      throw res?['message'] as String? ?? 'Failed to update destination.';
    }
    currentDestination = (res['destination'] as String?) ?? clean;
    if (!_isDisposed) {
      _destinationStreamController.add(currentDestination);
    }
  }

  void _startGpsStream() {
    _positionSubscription?.cancel();
    _positionSubscription = null;
    _gpsWatchdogTimer?.cancel();
    gpsStatus.value = 'Acquiring GPS signal...';

    const LocationSettings baseSettings = LocationSettings(
      accuracy: LocationAccuracy.bestForNavigation,
      distanceFilter: 0,
    );

    LocationSettings locationSettings = baseSettings;
    if (defaultTargetPlatform == TargetPlatform.android) {
      locationSettings = AndroidSettings(
        accuracy: LocationAccuracy.bestForNavigation,
        distanceFilter: 0,
        intervalDuration: const Duration(seconds: 3),
        foregroundNotificationConfig: const ForegroundNotificationConfig(
          notificationTitle: 'VahanSync Active Trip',
          notificationText: 'Broadcasting live bus GPS telemetry',
          enableWakeLock: true,
        ),
      );
    }

    void attachStream(LocationSettings settings, {bool canFallback = true}) {
      _positionSubscription = Geolocator.getPositionStream(
        locationSettings: settings,
      ).listen(
        (Position pos) {
          _handleNewPosition(pos);
        },
        onError: (err) {
          safePrint('getPositionStream error: $err');
          if (canFallback && defaultTargetPlatform == TargetPlatform.android) {
            _positionSubscription?.cancel();
            attachStream(baseSettings, canFallback: false);
          } else if (!_isDisposed) {
            gpsStatus.value = 'GPS Error: retrying...';
          }
        },
      );
    }

    attachStream(locationSettings);

    // Watchdog timer: ensures GPS still broadcasts every 4s even if OS/OEM
    // battery rules pause the continuous stream while stationary or indoors.
    _gpsWatchdogTimer = Timer.periodic(const Duration(seconds: 4), (_) async {
      if (_isDisposed || !isTripActive) return;
      final DateTime now = DateTime.now();
      if (_lastGpsMutationTime == null ||
          now.difference(_lastGpsMutationTime!).inMilliseconds >= 4000) {
        try {
          final Position pos = await Geolocator.getCurrentPosition(
            locationSettings: const LocationSettings(
              accuracy: LocationAccuracy.high,
              timeLimit: Duration(seconds: 3),
            ),
          );
          _handleNewPosition(pos);
        } catch (e) {
          safePrint('Watchdog GPS poll fallback skipped: $e');
        }
      }
    });
  }

  void _handleNewPosition(Position pos) {
    currentLat = pos.latitude;
    currentLng = pos.longitude;
    currentSpeed = (pos.speed * 3.6).clamp(0.0, 120.0);
    currentHeading = pos.heading;
    if (!_isDisposed) {
      gpsStatus.value = 'Live GPS (±${pos.accuracy.toStringAsFixed(0)}m)';
    }

    final DateTime now = DateTime.now();
    if (_lastGpsMutationTime == null ||
        now.difference(_lastGpsMutationTime!).inMilliseconds >= 2800) {
      _lastGpsMutationTime = now;
      _sendBusLocationMutation(
        currentLat,
        currentLng,
        currentSpeed,
        currentHeading,
      );
    }
  }

  Future<void> _sendBusLocationMutation(
    double lat,
    double lng,
    double speed,
    double heading,
  ) async {
    if (!isTripActive || activeTripId == null) return;

    try {
      final Map<String, dynamic>? result = await _invokeDriverTripAction(
        action: 'location',
        tripId: activeTripId,
        lat: lat,
        lng: lng,
        speed: speed,
        heading: heading,
      );

      if (result == null) return;

      // Sync if Admin forcibly ended this trip from the Web Console
      if (result['tripStatus'] == 'completed') {
        _stopLocalTimers();
        isTripActive = false;
        activeTripId = null;
        currentQrPayload = '';
        if (!_isDisposed) {
          gpsStatus.value = 'Ended by Dispatch';
          _tripStateStreamController.add(false);
        }
        onTripStateChanged?.call(false);
        return;
      }

      final String? serverDest = result['destination'] as String?;
      if (serverDest != null && serverDest != currentDestination) {
        currentDestination = serverDest;
        if (!_isDisposed) {
          _destinationStreamController.add(currentDestination);
        }
      }

      final int? serverCount = ((result['onBoardCount'] ?? result['boardedCount']) as num?)?.toInt();
      if (serverCount != null && serverCount != boardedCount) {
        boardedCount = serverCount;
        if (!_isDisposed) {
          _boardedCountStreamController.add(boardedCount);
        }
        onBoardedCountChanged?.call(boardedCount);
      }

      _processAlertMetadata(
        tripStatus: result['tripStatus'] as String?,
        buzzerAlertId: result['buzzerAlertId'] as String?,
        buzzerTarget: result['buzzerTarget'] as String?,
        buzzerMessage: result['buzzerMessage'] as String?,
      );
    } catch (e) {
      safePrint('Error executing telemetry location update: $e');
    }
  }

  void _processAlertMetadata({
    String? tripStatus,
    String? buzzerAlertId,
    String? buzzerTarget,
    String? buzzerMessage,
  }) {
    if (_isDisposed) return;
    if (tripStatus != null && tripStatus != currentTripStatus) {
      currentTripStatus = tripStatus;
      _tripStatusStreamController.add(tripStatus);
    }
    if (buzzerAlertId != null &&
        buzzerAlertId.isNotEmpty &&
        buzzerAlertId != _lastEmittedBuzzerId &&
        (buzzerTarget == 'driver' || buzzerTarget == 'all')) {
      _lastEmittedBuzzerId = buzzerAlertId;
      _buzzerStreamController.add((
        alertId: buzzerAlertId,
        target: buzzerTarget ?? 'all',
        message: buzzerMessage ?? 'Emergency Alert Triggered!',
      ));
    }
  }

  String _generateRotatingQr() {
    if (activeTripId == null || _qrSecret.isEmpty) return '';
    final int epochSeconds = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final String rawData = '$busId|$activeTripId|$epochSeconds';
    final hmac = Hmac(sha256, utf8.encode(_qrSecret));
    final Digest digest = hmac.convert(utf8.encode(rawData));
    final String payload = '$rawData|$digest';

    currentQrPayload = payload;
    if (!_isDisposed) {
      _qrStreamController.add(payload);
    }
    onQrPayloadChanged?.call(payload);
    return payload;
  }

  void _subscribeToBusLocationUpdates() {
    _subscription?.cancel();

    const String onUpdateBusLocationSubscription = r'''
      subscription OnUpdateBusLocation {
        onUpdateBusLocation {
          busId
          tripId
          lat
          lng
          speed
          heading
          boardedCount
          onBoardCount
          destination
          tripStatus
          sosCategory
          sosTriggerSource
          sosReporterCount
          buzzerAlertId
          buzzerTarget
          buzzerMessage
        }
      }
    ''';

    try {
      final subRequest = GraphQLRequest<String>(
        document: onUpdateBusLocationSubscription,
        authorizationMode: APIAuthorizationType.apiKey,
      );
      final Stream<GraphQLResponse<String>> operation = Amplify.API.subscribe(
        subRequest,
        onEstablished: () => safePrint('BusLocation subscription established'),
      );

      _subscription = operation.listen(
        (event) {
          if (event.data != null) {
            try {
              final Map<String, dynamic> map =
                  jsonDecode(event.data!) as Map<String, dynamic>;
              final Map<String, dynamic>? loc =
                  map['onUpdateBusLocation'] as Map<String, dynamic>?;
              if (loc != null && loc['busId'] == busId) {
                final int? newCount = ((loc['onBoardCount'] ?? loc['boardedCount']) as num?)?.toInt();
                if (newCount != null && newCount != boardedCount) {
                  boardedCount = newCount;
                  if (!_isDisposed) {
                    _boardedCountStreamController.add(boardedCount);
                  }
                  onBoardedCountChanged?.call(boardedCount);
                }
                final String? newDest = loc['destination'] as String?;
                if (newDest != null && newDest != currentDestination) {
                  currentDestination = newDest;
                  if (!_isDisposed) {
                    _destinationStreamController.add(currentDestination);
                  }
                }
                _processAlertMetadata(
                  tripStatus: loc['tripStatus'] as String?,
                  buzzerAlertId: loc['buzzerAlertId'] as String?,
                  buzzerTarget: loc['buzzerTarget'] as String?,
                  buzzerMessage: loc['buzzerMessage'] as String?,
                );
              }
            } catch (e) {
              safePrint('Error decoding subscription payload: $e');
            }
          }
        },
        onError: (err) => safePrint('Subscription error: $err'),
      );
    } catch (e) {
      safePrint('Error initiating subscription: $e');
    }
  }

  Future<void> triggerSos({String category = 'medical'}) async {
    if (activeTripId == null) return;
    final Map<String, dynamic>? res = await _invokeDriverTripAction(
      action: 'sos',
      tripId: activeTripId,
      sosCategory: category,
    );
    if (res != null && res['success'] != true) {
      throw res['message'] as String? ?? 'Failed to trigger SOS.';
    }
  }

  void _stopLocalTimers() {
    _positionSubscription?.cancel();
    _positionSubscription = null;
    _gpsWatchdogTimer?.cancel();
    _gpsWatchdogTimer = null;
    _qrTimer?.cancel();
    _qrTimer = null;
    _subscription?.cancel();
    _subscription = null;
  }

  /// Assigned passengers plus guests, with their status on the current trip.
  Future<List<RosterPassenger>> fetchRoster() async {
    final Map<String, dynamic>? res = await _invokeDriverTripAction(
      action: 'roster',
      tripId: activeTripId,
    );
    if (res == null || res['success'] != true) {
      throw res?['message'] as String? ?? 'Could not load passengers.';
    }
    final List<dynamic> raw = res['passengers'] as List<dynamic>? ?? [];
    return raw
        .whereType<Map>()
        .map((m) => RosterPassenger.fromJson(Map<String, dynamic>.from(m)))
        .toList();
  }

  /// Marks a passenger on or off the bus; returns the server's message.
  Future<String> markPassenger(String loginId, {required bool on}) async {
    if (activeTripId == null) throw 'Start the trip first.';
    final Map<String, dynamic>? res = await _invokeDriverTripAction(
      action: on ? 'mark_on' : 'mark_off',
      tripId: activeTripId,
      studentLoginId: loginId,
    );
    final String message = res?['message'] as String? ?? 'No response from server.';
    if (res?['success'] != true) throw message;
    return message;
  }

  /// Ends the trip on the server first, so a failed request keeps the trip running.
  Future<void> endTrip({bool breakdown = false}) async {
    DateTime resolvedEnd = DateTime.now();
    if (activeTripId != null) {
      final Map<String, dynamic>? res = await _invokeDriverTripAction(
        action: 'end',
        tripId: activeTripId,
        endReason: breakdown ? 'breakdown' : null,
      );
      if (res == null || res['success'] != true) {
        throw res?['message'] as String? ?? 'Server did not confirm the trip ended.';
      }
      final String? serverEndStr = res['endedAt'] as String?;
      if (serverEndStr != null) {
        resolvedEnd = DateTime.tryParse(serverEndStr)?.toLocal() ?? resolvedEnd;
      }
      activeTripId = null;
    }

    _stopLocalTimers();
    if (!_isDisposed) {
      gpsStatus.value = 'Trip Concluded';
    }
    if (tripStartedAt != null) {
      lastTripStartedAt = tripStartedAt;
      lastTripEndedAt = resolvedEnd;
      lastTripDirection = tripDirection;
    }
    tripStartedAt = null;
    isTripActive = false;
    currentQrPayload = '';
    if (!_isDisposed) {
      _tripStateStreamController.add(false);
    }
    onTripStateChanged?.call(false);
  }

  void dispose() {
    _isDisposed = true;
    _stopLocalTimers();
    gpsStatus.dispose();
    _qrStreamController.close();
    _boardedCountStreamController.close();
    _tripStateStreamController.close();
    _destinationStreamController.close();
    _buzzerStreamController.close();
    _tripStatusStreamController.close();
  }
}
