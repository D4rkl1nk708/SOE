package com.soe.estudos;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TecBrowserPlugin.class);
        registerPlugin(ExamPdfPlugin.class);
        registerPlugin(MentorBeatPlugin.class);
        super.onCreate(savedInstanceState);
        // Arranque frio vindo do toque na notificacao do Mentor.
        MentorBeatPlugin.captureTapIntent(getBridge(), getIntent(), false);
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // App ja aberto (singleTask): avisa a tela na hora.
        MentorBeatPlugin.captureTapIntent(getBridge(), intent, true);
    }
}
