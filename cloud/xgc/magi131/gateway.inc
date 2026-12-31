    # MAGI2 private preview. Studio keeps all session issuance and revocation.
    location ^~ /magi2/ {
        client_max_body_size 45m;
        proxy_set_header Host @@HOST@@;
        proxy_set_header Connection close;
        proxy_set_header Authorization "";
        proxy_set_header Proxy-Authorization "";
        proxy_next_upstream off;
        proxy_read_timeout 45s;
        proxy_pass http://127.0.0.1:18191;
    }
    location ~ ^/api/invoke/(engine_start|engine_restart|engine_free_vram|run_director_shot|run_director_batch|upscale_shot_take|generate_workshop_image|run_creative_tool|run_studio_media|quick_run_video|quick_run_image|quick_upscale_video|create_refmod|optimize_prompt|export_project_movie)$ {
        client_max_body_size 16m;
        proxy_set_header Host @@HOST@@;
        proxy_set_header Connection close;
        proxy_set_header Authorization "";
        proxy_set_header Proxy-Authorization "";
        proxy_next_upstream off;
        proxy_read_timeout 3600s;
        proxy_pass http://127.0.0.1:18191;
    }
