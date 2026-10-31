package com.v0nog.homeport;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) {
                    exitToSystem();
                    return;
                }
                getBridge().getWebView().evaluateJavascript(
                    "(() => { try { return !!window.Alpine?.store('app')?.goBackOrHome(); } catch (_) { return false; } })()",
                    handled -> { if (!"true".equals(handled)) exitToSystem(); }
                );
            }

            private void exitToSystem() {
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }
}
