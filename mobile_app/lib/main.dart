import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:amplify_flutter/amplify_flutter.dart';
import 'package:amplify_api/amplify_api.dart';
import 'package:geolocator/geolocator.dart';
import 'amplify_outputs.dart';
import 'screens/login_screen.dart';

const String _envAmplifyConfigJson =
    String.fromEnvironment('AMPLIFY_CONFIG_JSON', defaultValue: '');
const String _envAmplifyConfigB64 =
    String.fromEnvironment('AMPLIFY_CONFIG_B64', defaultValue: '');

String _resolveAmplifyConfig() {
  if (_envAmplifyConfigJson.trim().isNotEmpty) {
    return _envAmplifyConfigJson.trim();
  }
  if (_envAmplifyConfigB64.trim().isNotEmpty) {
    return utf8.decode(base64Decode(_envAmplifyConfigB64.trim()));
  }
  return amplifyconfig;
}

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await _configureAmplify();
  await _requestLocationPermissionOnStartup();
  runApp(const VahanSyncApp());
}

Future<void> _configureAmplify() async {
  try {
    final String rawConfig = _resolveAmplifyConfig();
    final Map<String, dynamic> decoded =
        jsonDecode(rawConfig) as Map<String, dynamic>;
    final dataSection = decoded['data'] as Map<String, dynamic>?;
    final String? endpoint = dataSection?['url'] as String?;
    final bool hasCustomMutations =
        rawConfig.contains('mobileLogin') && rawConfig.contains('driverTripAction');
    if (endpoint == null || endpoint.isEmpty) {
      safePrint('WARNING: Amplify data.url missing from configuration.');
    } else if (!hasCustomMutations) {
      safePrint(
        'WARNING: Mobile amplify_outputs may be stale for $endpoint. Run npm run sync:mobile with your deployed amplify_outputs.json before building.',
      );
    }

    await Amplify.addPlugin(AmplifyAPI());
    await Amplify.configure(rawConfig);
    safePrint('Amplify configured successfully for ${endpoint ?? "unknown"}');
  } on Exception catch (e) {
    safePrint('Error configuring Amplify: $e');
  }
}

Future<void> _requestLocationPermissionOnStartup() async {
  try {
    final LocationPermission permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      await Geolocator.requestPermission();
    }
  } catch (e) {
    safePrint('Error requesting startup location permission: $e');
  }
}

typedef MyApp = VahanSyncApp;
typedef RoleSwitcherScreen = LoginScreen;

class VahanSyncApp extends StatelessWidget {
  const VahanSyncApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'VahanSync',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
        colorScheme: const ColorScheme(
          brightness: Brightness.light,
          primary: Color(0xFF0F172A),
          onPrimary: Colors.white,
          secondary: Color(0xFF10B981),
          onSecondary: Colors.white,
          error: Color(0xFFEF4444),
          onError: Colors.white,
          surface: Color(0xFFFFFFFF),
          onSurface: Color(0xFF0F172A),
        ),
        cardTheme: CardThemeData(
          color: const Color(0xFFFFFFFF),
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: const BorderSide(color: Color(0xFFE2E8F0), width: 1),
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: const Color(0xFFF1F5F9),
          contentPadding:
              const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: BorderSide.none,
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFFE2E8F0), width: 1),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFF10B981), width: 2),
          ),
        ),
        elevatedButtonTheme: ElevatedButtonThemeData(
          style: ElevatedButton.styleFrom(
            backgroundColor: const Color(0xFF0F172A),
            foregroundColor: Colors.white,
            elevation: 0,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        appBarTheme: const AppBarTheme(
          backgroundColor: Colors.white,
          foregroundColor: Color(0xFF0F172A),
          elevation: 0,
          scrolledUnderElevation: 1,
        ),
      ),
      home: const LoginScreen(),
    );
  }
}
