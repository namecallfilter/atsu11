package app.atsu11.reader

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

internal class BookSheet(
    private val activity: Activity,
    title: String,
    onCancel: () -> Unit
) : Dialog(activity) {
    private val white = Color.rgb(243, 243, 243)
    private val muted = Color.rgb(180, 183, 186)
    private val ripple = ColorStateList.valueOf(0x22ffffff)
    private val subtitle = TextView(context).apply {
        textSize = 14f
        setTextColor(muted)
        setPadding(dp(20), 0, dp(20), dp(14))
        visibility = View.GONE
    }
    private val rows = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        showDividers = LinearLayout.SHOW_DIVIDER_MIDDLE
        dividerPadding = dp(20)
        dividerDrawable = GradientDrawable().apply {
            setColor(0x18ffffff)
            setSize(1, 1)
        }
    }

    init {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        window!!.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setGravity(Gravity.BOTTOM)
        }
        setOnCancelListener { onCancel() }
        val sheet = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            background = GradientDrawable().apply {
                setColor(Color.rgb(31, 32, 34))
                val r = dp(16).toFloat()
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
            }
        }
        sheet.addView(View(context).apply {
            background = GradientDrawable().apply {
                cornerRadius = dp(2).toFloat()
                setColor(0x55ffffff)
            }
        }, LinearLayout.LayoutParams(dp(34), dp(4)).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            topMargin = dp(10)
        })
        val header = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(12), dp(16), dp(14))
        }
        header.addView(TextView(context).apply {
            text = title
            textSize = 24f
            setTypeface(Typeface.DEFAULT, Typeface.BOLD)
            setTextColor(white)
            setPadding(0, 0, dp(8), 0)
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        header.addView(TextView(context).apply {
            text = "×"
            textSize = 24f
            setTextColor(white)
            gravity = Gravity.CENTER
            contentDescription = "Close"
            background = RippleDrawable(ripple, GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(0x16ffffff)
            }, null)
            setOnClickListener { cancel() }
        }, dp(40), dp(40))
        sheet.addView(header, MATCH_PARENT, WRAP_CONTENT)
        sheet.addView(subtitle, MATCH_PARENT, WRAP_CONTENT)
        sheet.addView(ScrollView(context).apply { addView(rows, MATCH_PARENT, WRAP_CONTENT) },
            MATCH_PARENT, MATCH_PARENT)
        setContentView(sheet)
    }

    override fun onStart() {
        super.onStart()
        window!!.setLayout(MATCH_PARENT, (activity.window.decorView.height * 0.92f).toInt())
    }

    fun status(text: String?) {
        subtitle.text = text
        subtitle.visibility = if (text == null) View.GONE else View.VISIBLE
    }

    fun row(text: String, checked: Boolean = false, action: () -> Unit) {
        val item = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(52)
            setPadding(dp(20), dp(12), dp(20), dp(12))
            foreground = RippleDrawable(ripple, null, ColorDrawable(Color.WHITE))
            setOnClickListener {
                dismiss()
                action()
            }
        }
        item.addView(TextView(context).apply {
            this.text = text
            textSize = 16f
            setTextColor(if (checked) white else muted)
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        if (checked) item.addView(TextView(context).apply {
            this.text = "✓"
            textSize = 20f
            setTextColor(white)
            setPadding(dp(12), 0, 0, 0)
            contentDescription = "Selected"
        })
        rows.addView(item, MATCH_PARENT, WRAP_CONTENT)
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()
}
