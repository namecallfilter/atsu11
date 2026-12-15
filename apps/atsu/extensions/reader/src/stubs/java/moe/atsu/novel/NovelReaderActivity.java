package moe.atsu.novel;

import android.app.Activity;

public abstract class NovelReaderActivity extends Activity {
    public enum Sheet { Listen }
    public androidx.compose.runtime.ParcelableSnapshotMutableState chapterComments$delegate;
    public androidx.compose.runtime.ParcelableSnapshotMutableState thread$delegate;
    public abstract NovelReaderModel getModel();
    public abstract void setSheet(Sheet sheet);
    public abstract void listen(int paragraph, int offset, String chapter);
    public abstract android.webkit.WebView pageWebView();
}
