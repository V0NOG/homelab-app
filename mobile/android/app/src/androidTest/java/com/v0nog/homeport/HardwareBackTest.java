package com.v0nog.homeport;

import android.view.KeyEvent;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Exercises an actual Android Back key through MainActivity and its WebView bridge. */
@RunWith(AndroidJUnit4.class)
public class HardwareBackTest {
    private String evaluate(ActivityScenario<MainActivity> scenario, String script) throws Exception {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script, value -> {
            result.set(value);
            latch.countDown();
        }));
        assertTrue("WebView script timed out", latch.await(5, TimeUnit.SECONDS));
        return result.get();
    }

    @Test
    public void backReachesAppThenFallsBackToAndroidAtRoot() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            // A deterministic SPA boundary. Browser tests separately exercise the real Alpine routes.
            scenario.onActivity(activity -> activity.getBridge().getWebView().loadDataWithBaseURL(
                "https://localhost/", "<html><body>Back test<script>window.backCalls=0;window.depth=1;"
                    + "window.Alpine={store:()=>({goBackOrHome:()=>{window.backCalls++;return window.depth-->0;}})};"
                    + "</script></body></html>", "text/html", "UTF-8", null));
            for (int i = 0; i < 50 && !"0".equals(evaluate(scenario, "window.backCalls")); i++) Thread.sleep(100);
            assertEquals("0", evaluate(scenario, "window.backCalls"));
            InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);
            for (int i = 0; i < 50 && !"1".equals(evaluate(scenario, "window.backCalls")); i++) Thread.sleep(100);
            assertEquals("1", evaluate(scenario, "window.backCalls"));
            assertEquals(Lifecycle.State.RESUMED, scenario.getState());
            InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);
            for (int i = 0; i < 50 && scenario.getState() == Lifecycle.State.RESUMED; i++) Thread.sleep(100);
            assertNotEquals("Back at root must leave the foreground activity", Lifecycle.State.RESUMED, scenario.getState());
        }
    }
}
