package app.atlas.maps;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.ResolvableApiException;
import com.google.android.gms.location.CurrentLocationRequest;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.LocationSettingsRequest;
import com.google.android.gms.location.LocationSettingsStatusCodes;
import com.google.android.gms.location.Priority;
import com.google.android.gms.tasks.CancellationTokenSource;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Atlas's own location source. Uses the same Android services Google Maps relies on, in order:
 *  1. the last known position (instant),
 *  2. Google Play services fused location (Wi-Fi, mobile masts and GPS),
 *  3. Android's own network / GPS providers as a fallback.
 * Nothing is stored. Positions are only passed to the app's JavaScript.
 */
@SuppressLint("MissingPermission") // every entry point checks hasCoarse() first
@CapacitorPlugin(
    name = "AtlasLocation",
    permissions = {
        @Permission(alias = "location", strings = {
            Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION
        })
    }
)
public class AtlasLocationPlugin extends Plugin {

    private FusedLocationProviderClient fused;
    private LocationCallback fusedCallback;
    private final List<LocationListener> managerListeners = new ArrayList<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private ActivityResultLauncher<IntentSenderRequest> settingsLauncher;
    private PluginCall pendingSettingsCall;

    @Override
    public void load() {
        fused = LocationServices.getFusedLocationProviderClient(getContext());
        // Must be registered while the activity is being created (plugins load in onCreate).
        settingsLauncher = getActivity().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> {
                PluginCall call = pendingSettingsCall;
                pendingSettingsCall = null;
                if (call == null) return;
                JSObject o = settingsStatus();
                o.put("dialogShown", true);
                o.put("accepted", result.getResultCode() == Activity.RESULT_OK);
                call.resolve(o);
            }
        );
    }

    private JSObject settingsStatus() {
        JSObject o = new JSObject();
        o.put("locationOn", locationOn());
        o.put("networkProvider", providerOn(LocationManager.NETWORK_PROVIDER));
        o.put("gpsProvider", providerOn(LocationManager.GPS_PROVIDER));
        return o;
    }

    // ---------- Google's "turn on location / location accuracy" dialog ----------

    /**
     * If Location or Google Location Accuracy is off, shows Google's standard one-tap dialog to turn
     * it on (the same one Google Maps uses). Resolves with the settings afterwards; never rejects.
     */
    @PluginMethod
    public void requestAccuracy(final PluginCall call) {
        if (!playServices() || settingsLauncher == null) {
            JSObject o = settingsStatus();
            o.put("dialogShown", false);
            o.put("reason", "no Google Play services");
            call.resolve(o);
            return;
        }
        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10000L).build();
        LocationSettingsRequest settings = new LocationSettingsRequest.Builder()
            .addLocationRequest(request)
            .setAlwaysShow(true)
            .build();
        LocationServices.getSettingsClient(getContext()).checkLocationSettings(settings).addOnCompleteListener(task -> {
            try {
                task.getResult(ApiException.class);
                JSObject o = settingsStatus();
                o.put("dialogShown", false);
                call.resolve(o);
            } catch (ApiException e) {
                if (e.getStatusCode() == LocationSettingsStatusCodes.RESOLUTION_REQUIRED && e instanceof ResolvableApiException) {
                    try {
                        pendingSettingsCall = call;
                        IntentSenderRequest dialog =
                            new IntentSenderRequest.Builder(((ResolvableApiException) e).getResolution()).build();
                        settingsLauncher.launch(dialog);
                        return;
                    } catch (Exception launchError) {
                        pendingSettingsCall = null;
                    }
                }
                JSObject o = settingsStatus();
                o.put("dialogShown", false);
                o.put("reason", "settings status " + e.getStatusCode());
                call.resolve(o);
            }
        });
    }

    // ---------- helpers ----------

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasCoarse() {
        return granted(Manifest.permission.ACCESS_COARSE_LOCATION) || granted(Manifest.permission.ACCESS_FINE_LOCATION);
    }

    private boolean playServices() {
        try {
            return GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(getContext()) == ConnectionResult.SUCCESS;
        } catch (Exception e) {
            return false;
        }
    }

    private LocationManager manager() {
        return (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
    }

    private boolean providerOn(String provider) {
        try {
            return manager().isProviderEnabled(provider);
        } catch (Exception e) {
            return false;
        }
    }

    private boolean locationOn() {
        return LocationManagerCompat.isLocationEnabled(manager());
    }

    private static long ageMs(Location l) {
        return (SystemClock.elapsedRealtimeNanos() - l.getElapsedRealtimeNanos()) / 1_000_000L;
    }

    private static JSObject toJs(Location l, String source) {
        JSObject o = new JSObject();
        o.put("latitude", l.getLatitude());
        o.put("longitude", l.getLongitude());
        o.put("accuracy", l.hasAccuracy() ? (double) l.getAccuracy() : 9999.0);
        o.put("heading", l.hasBearing() ? (Object) (double) l.getBearing() : JSONObject.NULL);
        o.put("speed", l.hasSpeed() ? (Object) (double) l.getSpeed() : JSONObject.NULL);
        o.put("time", l.getTime());
        o.put("ageMs", ageMs(l));
        o.put("source", source);
        o.put("provider", l.getProvider() == null ? "unknown" : l.getProvider());
        return o;
    }

    /** Fails the call if permission is missing or location is switched off. */
    private boolean precheck(PluginCall call) {
        if (!hasCoarse()) {
            call.reject("Location permission is not granted", "DENIED");
            return false;
        }
        if (!locationOn()) {
            call.reject("Location is switched off", "OFF");
            return false;
        }
        return true;
    }

    // ---------- one position ----------

    @PluginMethod
    public void getLocation(final PluginCall call) {
        if (!precheck(call)) return;
        final long maxAge = call.getLong("maximumAge", 120000L);
        final int timeout = call.getInt("timeout", 15000);
        final boolean precise = call.getBoolean("precise", false);

        if (!playServices()) {
            fromManager(call, null, timeout, "no Google Play services");
            return;
        }
        fused.getLastLocation().addOnCompleteListener(lastTask -> {
            final Location last = lastTask.isSuccessful() ? lastTask.getResult() : null;
            if (last != null && ageMs(last) <= maxAge) {
                call.resolve(toJs(last, "fused-last"));
                return;
            }
            CurrentLocationRequest request = new CurrentLocationRequest.Builder()
                .setPriority(precise ? Priority.PRIORITY_HIGH_ACCURACY : Priority.PRIORITY_BALANCED_POWER_ACCURACY)
                .setDurationMillis(timeout)
                .setMaxUpdateAgeMillis(maxAge)
                .build();
            CancellationTokenSource cancel = new CancellationTokenSource();
            fused.getCurrentLocation(request, cancel.getToken()).addOnCompleteListener(task -> {
                Location current = task.isSuccessful() ? task.getResult() : null;
                if (current != null) {
                    call.resolve(toJs(current, "fused-current"));
                } else {
                    String why = task.getException() != null ? task.getException().getMessage() : "fused gave no position";
                    fromManager(call, last, Math.min(timeout, 10000), why);
                }
            });
        });
    }

    /** Fallback: newest last-known position from any provider, else a fresh network/GPS fix. */
    private void fromManager(final PluginCall call, Location fusedLast, int timeout, final String reason) {
        LocationManager m = manager();
        Location best = fusedLast;
        for (String p : m.getProviders(true)) {
            try {
                Location l = m.getLastKnownLocation(p);
                if (l != null && (best == null || l.getElapsedRealtimeNanos() > best.getElapsedRealtimeNanos())) best = l;
            } catch (Exception ignored) {
                // provider not usable
            }
        }
        if (best != null && ageMs(best) <= 30 * 60 * 1000L) {
            call.resolve(toJs(best, "last-known"));
            return;
        }

        final boolean[] done = { false };
        final List<LocationListener> listeners = new ArrayList<>();
        final Runnable finish = () -> {
            for (LocationListener l : listeners) m.removeUpdates(l);
        };
        for (String p : new String[] { LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER }) {
            if (!providerOn(p)) continue;
            LocationListener listener = new SimpleListener() {
                @Override
                public void onLocationChanged(Location l) {
                    if (done[0]) return;
                    done[0] = true;
                    finish.run();
                    call.resolve(toJs(l, "manager-" + l.getProvider()));
                }
            };
            listeners.add(listener);
            try {
                m.requestLocationUpdates(p, 0L, 0f, listener, Looper.getMainLooper());
            } catch (Exception ignored) {
                // provider not usable
            }
        }
        final Location stale = best;
        handler.postDelayed(() -> {
            if (done[0]) return;
            done[0] = true;
            finish.run();
            if (stale != null) call.resolve(toJs(stale, "last-known-old"));
            else call.reject("No position from Android (" + reason + ")", "TIMEOUT");
        }, timeout);
    }

    // ---------- continuous updates ----------

    @PluginMethod
    public void startWatch(PluginCall call) {
        stopAll();
        if (!precheck(call)) return;
        if (playServices()) {
            LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 2000L)
                .setMinUpdateIntervalMillis(1000L)
                .setWaitForAccurateLocation(false)
                .build();
            fusedCallback = new LocationCallback() {
                @Override
                public void onLocationResult(LocationResult result) {
                    Location l = result.getLastLocation();
                    if (l != null) notifyListeners("location", toJs(l, "fused"));
                }
            };
            fused.requestLocationUpdates(request, fusedCallback, Looper.getMainLooper());
        }
        // Network location answers indoors when GPS can't; GPS directly only without Play services.
        LocationManager m = manager();
        List<String> providers = new ArrayList<>();
        providers.add(LocationManager.NETWORK_PROVIDER);
        if (!playServices()) providers.add(LocationManager.GPS_PROVIDER);
        for (String p : providers) {
            if (!providerOn(p)) continue;
            LocationListener listener = new SimpleListener() {
                @Override
                public void onLocationChanged(Location l) {
                    notifyListeners("location", toJs(l, "manager-" + l.getProvider()));
                }
            };
            try {
                m.requestLocationUpdates(p, 2000L, 0f, listener, Looper.getMainLooper());
                managerListeners.add(listener);
            } catch (Exception ignored) {
                // provider not usable
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stopWatch(PluginCall call) {
        stopAll();
        call.resolve();
    }

    private void stopAll() {
        if (fusedCallback != null && fused != null) fused.removeLocationUpdates(fusedCallback);
        fusedCallback = null;
        LocationManager m = manager();
        for (LocationListener l : managerListeners) m.removeUpdates(l);
        managerListeners.clear();
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
    }

    // ---------- diagnostics (shown in Settings → Location check) ----------

    @PluginMethod
    public void diagnostics(PluginCall call) {
        JSObject o = new JSObject();
        o.put("android", Build.VERSION.SDK_INT);
        o.put("playServices", playServices());
        o.put("coarsePermission", granted(Manifest.permission.ACCESS_COARSE_LOCATION));
        o.put("finePermission", granted(Manifest.permission.ACCESS_FINE_LOCATION));
        o.put("locationOn", locationOn());
        o.put("gpsProvider", providerOn(LocationManager.GPS_PROVIDER));
        o.put("networkProvider", providerOn(LocationManager.NETWORK_PROVIDER));
        call.resolve(o);
    }

    /** LocationListener with no-op defaults, safe on older Android versions too. */
    private abstract static class SimpleListener implements LocationListener {
        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {}

        @Override
        public void onProviderEnabled(String provider) {}

        @Override
        public void onProviderDisabled(String provider) {}
    }
}
