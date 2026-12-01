package app.atlas.maps;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Atlas's own plugins must be registered before the bridge starts.
        registerPlugin(AtlasLocationPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
