import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// VahanSync "depot board" palette, shared with the admin console.
///
/// Ink is the route board, tarmac grey is the page, school-bus yellow marks
/// buses and the one primary action on a screen, route blue draws lines and
/// links. Green, red and amber keep their usual status meanings.
class AppColors {
  AppColors._();

  // Ink & surfaces
  static const Color ink = Color(0xFF1B2330);
  static const Color inkSoft = Color(0xFF343E4E);
  static const Color secondary = Color(0xFF4A5464);
  static const Color muted = Color(0xFF6B7482);
  static const Color faint = Color(0xFF939CAB);
  static const Color line = Color(0xFFC5CCD4);
  static const Color hairline = Color(0xFFDADFE4);
  static const Color sunken = Color(0xFFF3F4F6);
  static const Color page = Color(0xFFEDEFF1);
  static const Color surface = Color(0xFFFFFFFF);

  // Signal yellow (buses, primary action)
  static const Color signal = Color(0xFFF2B705);
  static const Color signalDeep = Color(0xFFD9A300);
  static const Color signalWash = Color(0xFFFFF6D6);
  static const Color signalLine = Color(0xFFF7DC85);

  // Route blue
  static const Color route = Color(0xFF2350C2);
  static const Color routeInk = Color(0xFF1A3C93);
  static const Color routeWash = Color(0xFFEAF0FB);
  static const Color routeLine = Color(0xFFBFD0F2);

  // Go (boarded, on time, paid)
  static const Color go = Color(0xFF1D8A4E);
  static const Color goDeep = Color(0xFF1D7A45);
  static const Color goInk = Color(0xFF14532F);
  static const Color goWash = Color(0xFFEAF5EE);
  static const Color goLine = Color(0xFFB9DEC6);

  // Stop (SOS, errors)
  static const Color stop = Color(0xFFC42B3B);
  static const Color stopInk = Color(0xFF8F1E2A);
  static const Color stopWash = Color(0xFFFBECEE);
  static const Color stopLine = Color(0xFFF1C4CA);

  // Caution (fees due, delays)
  static const Color amber = Color(0xFFD68C00);
  static const Color amberInk = Color(0xFF8A5300);
}

class AppTheme {
  AppTheme._();

  static const double radiusControl = 10;
  static const double radiusCard = 14;
  static const double radiusPlate = 4;

  static ThemeData light() {
    // google_fonts 9 ships its own TextTheme type, so set the family directly.
    final base = ThemeData(
      useMaterial3: true,
      brightness: Brightness.light,
      fontFamily: GoogleFonts.overpass().fontFamily,
    );
    final textTheme = base.textTheme.apply(
      bodyColor: AppColors.ink,
      displayColor: AppColors.ink,
    );

    return base.copyWith(
      scaffoldBackgroundColor: AppColors.page,
      textTheme: textTheme,
      colorScheme: const ColorScheme(
        brightness: Brightness.light,
        primary: AppColors.ink,
        onPrimary: Colors.white,
        secondary: AppColors.signal,
        onSecondary: AppColors.ink,
        tertiary: AppColors.route,
        onTertiary: Colors.white,
        error: AppColors.stop,
        onError: Colors.white,
        surface: AppColors.surface,
        onSurface: AppColors.ink,
        outline: AppColors.line,
        outlineVariant: AppColors.hairline,
      ),
      cardTheme: CardThemeData(
        color: AppColors.surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(radiusCard),
          side: const BorderSide(color: AppColors.hairline, width: 1),
        ),
      ),
      dividerTheme: const DividerThemeData(color: AppColors.hairline, space: 1),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: AppColors.surface,
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
        labelStyle: const TextStyle(color: AppColors.secondary),
        hintStyle: const TextStyle(color: AppColors.faint),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusControl),
          borderSide: const BorderSide(color: AppColors.line),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusControl),
          borderSide: const BorderSide(color: AppColors.line, width: 1),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusControl),
          borderSide: const BorderSide(color: AppColors.route, width: 2),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusControl),
          borderSide: const BorderSide(color: AppColors.stop, width: 1.5),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: AppColors.ink,
          foregroundColor: Colors.white,
          elevation: 0,
          minimumSize: const Size(0, 48),
          textStyle: GoogleFonts.overpass(fontWeight: FontWeight.w800, fontSize: 15),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusControl),
          ),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: AppColors.signal,
          foregroundColor: AppColors.ink,
          minimumSize: const Size(0, 48),
          textStyle: GoogleFonts.overpass(fontWeight: FontWeight.w800, fontSize: 15),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusControl),
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: AppColors.ink,
          minimumSize: const Size(0, 44),
          side: const BorderSide(color: AppColors.line),
          textStyle: GoogleFonts.overpass(fontWeight: FontWeight.w700),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusControl),
          ),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: AppColors.route,
          textStyle: GoogleFonts.overpass(fontWeight: FontWeight.w700),
        ),
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: AppColors.ink,
        foregroundColor: Colors.white,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        titleTextStyle: GoogleFonts.overpass(
          fontSize: 19,
          fontWeight: FontWeight.w800,
          color: Colors.white,
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: AppColors.ink,
        contentTextStyle: GoogleFonts.overpass(
          color: Colors.white,
          fontWeight: FontWeight.w600,
        ),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(radiusControl)),
      ),
      chipTheme: base.chipTheme.copyWith(
        backgroundColor: AppColors.sunken,
        side: const BorderSide(color: AppColors.hairline),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(radiusPlate * 2)),
      ),
      progressIndicatorTheme: const ProgressIndicatorThemeData(color: AppColors.ink),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.all(Colors.white),
        trackColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.selected) ? AppColors.go : AppColors.line,
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(radiusCard + 4)),
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: AppColors.surface,
        showDragHandle: true,
      ),
    );
  }
}

/// A bus registration rendered as a number plate: the signature element
/// shared with the admin console.
class BusPlate extends StatelessWidget {
  const BusPlate(this.busId, {super.key, this.large = false});

  final String busId;
  final bool large;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.symmetric(horizontal: large ? 10 : 7, vertical: large ? 4 : 2),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(AppTheme.radiusPlate),
        border: Border.all(color: AppColors.ink, width: 1.5),
      ),
      child: Text(
        busId,
        style: GoogleFonts.overpass(
          fontSize: large ? 16 : 12,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.6,
          color: AppColors.ink,
          height: 1.2,
        ),
      ),
    );
  }
}
