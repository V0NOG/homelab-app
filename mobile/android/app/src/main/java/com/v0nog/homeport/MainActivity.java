package com.v0nog.homeport;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        openJamInvite(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openJamInvite(intent);
    }

    private void openJamInvite(Intent intent) {
        Uri link = intent == null ? null : intent.getData();
        if (link == null || !"atrium".equals(link.getScheme()) || !"join".equals(link.getHost())) return;
        String serverText = link.getQueryParameter("server");
        String jam = link.getQueryParameter("jam");
        String invite = link.getQueryParameter("invite");
        if (serverText == null || jam == null || !jam.matches("[a-f0-9]{24}") ||
                invite == null || invite.length() < 20 || invite.length() > 100) return;
        Uri server = Uri.parse(serverText);
        if (server.getHost() == null || server.getUserInfo() != null || server.getQuery() != null ||
                server.getFragment() != null || (server.getPath() != null && !server.getPath().isEmpty() && !"/".equals(server.getPath())) ||
                !("https".equals(server.getScheme()) ||
                        ("http".equals(server.getScheme()) && server.getHost().endsWith(".local")))) return;
        String destination = server.buildUpon().path("/").clearQuery().fragment(null).build().toString()
                + "?jam=" + jam + "#invite=" + Uri.encode(invite);
        if (bridge != null && bridge.getWebView() != null)
            bridge.getWebView().post(() -> bridge.getWebView().loadUrl(destination));
    }
}
