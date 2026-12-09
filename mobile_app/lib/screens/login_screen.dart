import 'package:flutter/material.dart';
import '../models/user_session.dart';
import '../services/auth_session_service.dart';
import 'driver_screen.dart';
import 'student_screen.dart';
import 'parent_screen.dart';

enum UserRole { driver, student, parent }

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  UserRole _selectedRole = UserRole.driver;
  final TextEditingController _idController = TextEditingController();
  final TextEditingController _pinController = TextEditingController();
  bool _obscurePin = true;
  bool _isLoading = false;

  void _selectRole(UserRole role) {
    setState(() {
      _selectedRole = role;
    });
  }

  String get _idLabel {
    switch (_selectedRole) {
      case UserRole.driver:
        return 'Driver ID';
      case UserRole.student:
        return 'Login ID';
      case UserRole.parent:
        return 'Parent Phone Number';
    }
  }

  String get _idHint {
    switch (_selectedRole) {
      case UserRole.driver:
        return 'e.g. driver_01';
      case UserRole.student:
        return 'e.g. 24AIE001 or student_01';
      case UserRole.parent:
        return 'e.g. 9876543210';
    }
  }

  IconData get _idIcon {
    switch (_selectedRole) {
      case UserRole.driver:
        return Icons.badge_rounded;
      case UserRole.student:
        return Icons.school_rounded;
      case UserRole.parent:
        return Icons.phone_android_rounded;
    }
  }

  String get _loginButtonText {
    switch (_selectedRole) {
      case UserRole.driver:
        return 'Login as Driver';
      case UserRole.student:
        return 'Login as Passenger';
      case UserRole.parent:
        return 'Login as Parent';
    }
  }

  Future<void> _handleLogin() async {
    final String id = _idController.text.trim();
    final String pin = _pinController.text.trim();

    if (id.isEmpty || pin.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          backgroundColor: Color(0xFFEF4444),
          content: Text('Please enter both your ID and PIN.'),
        ),
      );
      return;
    }

    setState(() => _isLoading = true);
    final AuthLoginResult result = await AuthSessionService.login(
      loginId: id,
      pin: pin,
      role: _selectedRole.name,
    );
    if (!mounted) return;
    setState(() => _isLoading = false);

    if (!result.success || result.session == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          backgroundColor: const Color(0xFFEF4444),
          content: Text(result.message),
        ),
      );
      return;
    }

    final UserSession session = result.session!;
    _pinController.clear();
    if (session.privacyNoticeAt == null) {
      await _showPrivacyNotice(session);
      if (!mounted) return;
    }

    Widget nextScreen;
    switch (_selectedRole) {
      case UserRole.driver:
        nextScreen = DriverScreen(session: session);
        break;
      case UserRole.student:
        nextScreen = StudentScreen(session: session);
        break;
      case UserRole.parent:
        nextScreen = ParentScreen(session: session);
        break;
    }

    Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => nextScreen),
    );
  }

  /// Shown once: what this app records for the signed-in role, and for how long.
  Future<void> _showPrivacyNotice(UserSession session) async {
    final List<String> points = switch (session.role) {
      'driver' => [
          "During a trip, this phone shares the bus's live GPS location and the route it drives.",
          'Trip start and end times, distance, and passenger counts are recorded.',
        ],
      'parent' => [
          "You can see your ward's bus location and where they got on and off.",
          'Your phone number is used as your login ID.',
        ],
      _ => [
          'When you scan the bus QR to get on or off, your location is checked against the bus (within 50 m) and saved with the nearest stop.',
          'Your rides (date, bus, stops) are recorded for attendance, safety alerts and parent updates.',
        ],
    };
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => AlertDialog(
        title: const Text('Your data in VahanSync'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (final String p in points)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text('• $p', style: const TextStyle(fontSize: 13)),
                ),
              const Text(
                'Exact locations and bus routes are deleted automatically after 6 months. '
                'Ride records (date, bus and stop names) are kept. '
                'Ask the transport office to delete your ride history.',
                style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
              ),
            ],
          ),
        ),
        actions: [
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Got it'),
          ),
        ],
      ),
    );
    await AuthSessionService.acknowledgePrivacyNotice(session.sessionToken);
  }

  @override
  void dispose() {
    _idController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFF8FAFC),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 32.0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const SizedBox(height: 12),
              // Brand Header
              Center(
                child: Container(
                  width: 80,
                  height: 80,
                  decoration: BoxDecoration(
                    gradient: const LinearGradient(
                      colors: [Color(0xFF10B981), Color(0xFF059669)],
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                    ),
                    borderRadius: BorderRadius.circular(24),
                    boxShadow: [
                      BoxShadow(
                        color: const Color(0xFF10B981).withValues(alpha: 0.35),
                        blurRadius: 20,
                        offset: const Offset(0, 8),
                      ),
                    ],
                  ),
                  child: const Icon(
                    Icons.directions_bus_rounded,
                    size: 46,
                    color: Colors.white,
                  ),
                ),
              ),
              const SizedBox(height: 20),
              const Text(
                'VahanSync',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 30,
                  fontWeight: FontWeight.w800,
                  color: Color(0xFF0F172A),
                  letterSpacing: -0.5,
                ),
              ),
              const SizedBox(height: 6),
              const Text(
                'Smart Campus Transit',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w500,
                  color: Color(0xFF64748B),
                ),
              ),
              const SizedBox(height: 32),

              // Elevated Card containing Role Selector + Inputs + Action
              Container(
                padding: const EdgeInsets.all(22.0),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: const Color(0xFFE2E8F0)),
                  boxShadow: [
                    BoxShadow(
                      color: const Color(0xFF0F172A).withValues(alpha: 0.05),
                      blurRadius: 18,
                      offset: const Offset(0, 6),
                    ),
                  ],
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Sleek 3-tab Role Selector
                    Container(
                      padding: const EdgeInsets.all(4),
                      decoration: BoxDecoration(
                        color: const Color(0xFFF1F5F9),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: _buildRoleTab(
                              role: UserRole.driver,
                              label: 'Driver Mode',
                              icon: Icons.drive_eta_rounded,
                            ),
                          ),
                          Expanded(
                            child: _buildRoleTab(
                              role: UserRole.student,
                              label: 'Passenger Mode',
                              icon: Icons.directions_walk_rounded,
                            ),
                          ),
                          Expanded(
                            child: _buildRoleTab(
                              role: UserRole.parent,
                              label: 'Parent Mode',
                              icon: Icons.family_restroom_rounded,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 24),

                    // ID Input
                    Text(
                      _idLabel,
                      style: const TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: Color(0xFF334155),
                      ),
                    ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: _idController,
                      textInputAction: TextInputAction.next,
                      decoration: InputDecoration(
                        prefixIcon: Icon(_idIcon, size: 20, color: const Color(0xFF64748B)),
                        hintText: _idHint,
                        hintStyle: const TextStyle(fontSize: 13, color: Color(0xFF94A3B8)),
                      ),
                    ),
                    const SizedBox(height: 18),

                    // PIN Input
                    const Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'Security PIN',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: Color(0xFF334155),
                          ),
                        ),
                        Text(
                          '4-6 Digits',
                          style: TextStyle(
                            fontSize: 11,
                            color: Color(0xFF94A3B8),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: _pinController,
                      obscureText: _obscurePin,
                      keyboardType: TextInputType.number,
                      maxLength: 6,
                      textInputAction: TextInputAction.done,
                      onSubmitted: (_) {
                        if (!_isLoading) _handleLogin();
                      },
                      decoration: InputDecoration(
                        counterText: '',
                        prefixIcon: const Icon(
                          Icons.lock_outline_rounded,
                          size: 20,
                          color: Color(0xFF64748B),
                        ),
                        suffixIcon: IconButton(
                          icon: Icon(
                            _obscurePin
                                ? Icons.visibility_outlined
                                : Icons.visibility_off_outlined,
                            size: 20,
                            color: const Color(0xFF64748B),
                          ),
                          onPressed: () {
                            setState(() {
                              _obscurePin = !_obscurePin;
                            });
                          },
                        ),
                        hintText: 'Enter 4-6 digit PIN',
                        hintStyle: const TextStyle(fontSize: 13, color: Color(0xFF94A3B8)),
                      ),
                    ),
                    const SizedBox(height: 24),

                    // Full-width 52px-tall primary login button
                    SizedBox(
                      height: 52,
                      child: ElevatedButton(
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF0F172A),
                          foregroundColor: Colors.white,
                          elevation: 0,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        onPressed: _isLoading ? null : _handleLogin,
                        child: _isLoading
                            ? const SizedBox(
                                width: 22,
                                height: 22,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2.2,
                                  color: Colors.white,
                                ),
                              )
                            : Row(
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Text(
                                    _loginButtonText,
                                    style: const TextStyle(
                                      fontSize: 15,
                                      fontWeight: FontWeight.bold,
                                      letterSpacing: 0.3,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  const Icon(Icons.arrow_forward_rounded, size: 18),
                                ],
                              ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 24),

              // Security notice
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                decoration: BoxDecoration(
                  color: const Color(0xFFF1F5F9),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFFE2E8F0)),
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.verified_user_outlined,
                      size: 18,
                      color: Color(0xFF10B981),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'Verified via AWS AppSync. Contact your transport coordinator if you need a PIN reset.',
                        style: TextStyle(
                          fontSize: 12,
                          color: Colors.blueGrey.shade700,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildRoleTab({
    required UserRole role,
    required String label,
    required IconData icon,
  }) {
    final bool isSelected = _selectedRole == role;

    return InkWell(
      onTap: () => _selectRole(role),
      borderRadius: BorderRadius.circular(10),
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: BoxDecoration(
          color: isSelected ? Colors.white : Colors.transparent,
          borderRadius: BorderRadius.circular(10),
          boxShadow: isSelected
              ? [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.06),
                    blurRadius: 4,
                    offset: const Offset(0, 2),
                  ),
                ]
              : null,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              icon,
              size: 20,
              color: isSelected ? const Color(0xFF10B981) : const Color(0xFF64748B),
            ),
            const SizedBox(height: 4),
            Text(
              label,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 11,
                fontWeight: isSelected ? FontWeight.bold : FontWeight.w500,
                color: isSelected ? const Color(0xFF0F172A) : const Color(0xFF64748B),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
