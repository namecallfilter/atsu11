package moe.atsu.novel;

public abstract class NovelChapter {
    public String id;
    public java.util.List<String> paragraphs;
    public abstract String getHeading();
}
